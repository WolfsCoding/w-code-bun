import { Context, Effect, Layer } from "effect";
import { asyncMethod, persist, PersistenceError, syncMethod, syncResult } from "./persistence";
import {
  appendReplyText,
  appendSteer,
  titleSeed,
  completedText,
  type ReplyText,
} from "@w-code/contracts/transcript";
import { savedAccess } from "@w-code/agents/access";
import { canResumeAt } from "@w-code/agents/providers";
import type { StepPatches } from "@w-code/agents";
import { changes, holdsCredentials, snapshotEffect, type Snapshot } from "./checkpoints";
import type { CutTurn } from "./continuations";
import type { Database } from "bun:sqlite";
import type {
  Job,
  Message,
  Provider,
  Thread,
  TurnEvent,
  TurnChange,
  TurnSummary,
  WireEvent,
  OutputFrame,
} from "@w-code/contracts";
import type { Workspace } from "@w-code/workspace";

export const stoppedByUser = {
  type: "error",
  value: "Stopped",
  stoppedByUser: true,
} satisfies WireEvent;
const recordingFailed = {
  type: "error",
  value: "Could not save the end of this turn.",
} satisfies WireEvent;

type Row = Omit<TurnSummary, "account"> & {
  account: string | null;
  thread: string;
  session: string | null;
};
const accountOf = ({ account }: Pick<Row, "account">) => (account === null ? {} : { account });
/** The first status of a turn that `/clear` made the first of a new session. */
export const NEW_SESSION = "New session";
/** The longest patch of one file that a tool call leaves in the journal. */
const MAX_PATCH = 512 * 1024;
type RecordRow = { sequence: number; time: number; payload: string };

function createTables(db: Database) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS turns(
      scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL,
      provider TEXT NOT NULL, access TEXT NOT NULL, userText TEXT NOT NULL, started INTEGER NOT NULL,
      status TEXT NOT NULL, session TEXT, coverage TEXT NOT NULL, pending INTEGER NOT NULL,
      account TEXT, PRIMARY KEY(scope,thread,id));
    CREATE TABLE IF NOT EXISTS turnEvents(
      sequence INTEGER PRIMARY KEY, scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL,
      time INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS eventStream ON turnEvents(scope,thread,id,sequence);
    CREATE TABLE IF NOT EXISTS turnBaselines(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,baseline TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id));
    CREATE TABLE IF NOT EXISTS turnChanges(
      scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, path TEXT NOT NULL,
      before TEXT, after TEXT, version TEXT, PRIMARY KEY(scope,thread,id,path));
    CREATE TABLE IF NOT EXISTS restoredFiles(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id,path));
    CREATE TABLE IF NOT EXISTS restoreIntents(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id,path));
    CREATE TABLE IF NOT EXISTS checkpointStages(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,
      name TEXT NOT NULL,identity TEXT NOT NULL,side TEXT NOT NULL,pid INTEGER NOT NULL,
      PRIMARY KEY(scope,name));
    CREATE TABLE IF NOT EXISTS checkpointModes(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,path TEXT NOT NULL,createMode INTEGER NOT NULL,
      PRIMARY KEY(scope,thread,id,path));
    CREATE TABLE IF NOT EXISTS turnPatches(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,step TEXT NOT NULL,files TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id,step));
    CREATE TABLE IF NOT EXISTS turnCursors(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,cursor TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id));
    CREATE TABLE IF NOT EXISTS commandOutputs(
      scope TEXT NOT NULL,thread TEXT NOT NULL,id TEXT NOT NULL,step TEXT NOT NULL,output TEXT NOT NULL,
      PRIMARY KEY(scope,thread,id,step));
  `);
  // Profiles from before a provider could have several accounts.
  if (!db.query("SELECT 1 FROM pragma_table_info('turns') WHERE name='account'").get())
    db.run("ALTER TABLE turns ADD COLUMN account TEXT");
}

/** Tells whether a checkout's journal has turns that its saved threads can lack, or still show. */
export function journalsAhead(db: Database) {
  createTables(db);
  const ahead = db.query(
    "SELECT 1 FROM turns WHERE scope=? AND (pending=1 OR status='rolled_back') LIMIT 1",
  );
  return (scope: string) => !!ahead.get(scope);
}

/** A deleted thread keeps no transcript, prompt or checkpoint contents. Its folder can be gone. */
export function forgetTurns(db: Database, scope: string, thread: string) {
  createTables(db);
  db.transaction(() => {
    for (const table of [
      "turnEvents",
      "turnBaselines",
      "turnChanges",
      "restoredFiles",
      "restoreIntents",
      "checkpointModes",
      "turnPatches",
      "turnCursors",
      "commandOutputs",
      "turns",
    ])
      db.run(`DELETE FROM ${table} WHERE scope=? AND thread=?`, [scope, thread]);
  })();
}

// One journal per checkout. Its scope names the checkout and the frontend that owns the turns.
function prepareHistory(db: Database, scope: string, workspace: Workspace) {
  createTables(db);
  const recordStage = db.query("INSERT INTO checkpointStages VALUES(?,?,?,?,?,?,?,?)");
  const clearStage = db.query("DELETE FROM checkpointStages WHERE scope=? AND name=?");
  // Recover before gathering another baseline. A concurrent host may be writing
  // into the same checkout, so require positive evidence that its process exited.
  const interruptedStages = db.query<
    { path: string; name: string; identity: string; pid: number; contents: string | null },
    [string]
  >(`SELECT path,name,identity,pid,CASE side WHEN 'before' THEN before WHEN 'after' THEN after END AS contents
      FROM checkpointStages LEFT JOIN turnChanges USING(scope,thread,id,path) WHERE scope=?`);
  for (const stage of interruptedStages.all(scope)) {
    if (!Number.isSafeInteger(stage.pid) || stage.pid <= 0) continue;
    try {
      process.kill(stage.pid, 0);
      continue;
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ESRCH") continue;
    }
    try {
      if (stage.contents !== null)
        workspace.cleanCheckpointStage(stage.path, stage.name, stage.identity, stage.contents);
    } catch {
      // Never block workspace startup on an inaccessible directory or changed path.
      continue;
    }
    clearStage.run(scope, stage.name);
  }
  const pending = db.query<Row, [string]>(
    "SELECT * FROM turns WHERE scope=? AND pending=1 ORDER BY started,rowid",
  );
  const saved = db.query("UPDATE turns SET pending=0 WHERE scope=? AND thread=? AND id=?");
  const insert = db.query("INSERT INTO turnEvents(scope,thread,id,time,payload) VALUES(?,?,?,?,?)");
  const recordSession = db.query("UPDATE turns SET session=? WHERE scope=? AND thread=? AND id=?");
  const finish = db.query("UPDATE turns SET status=?,coverage=? WHERE scope=? AND thread=? AND id=?");
  const writeFile = db.query("INSERT INTO turnChanges VALUES(?,?,?,?,?,?,?)");
  const writeMode = db.query("INSERT INTO checkpointModes VALUES(?,?,?,?,?)");
  function recordChange(thread: string, id: string, file: TurnChange) {
    writeFile.run(scope, thread, id, file.path, file.before, file.after, file.version);
    if (file.createMode != null) writeMode.run(scope, thread, id, file.path, file.createMode & 0o777);
  }
  const markRestored = db.query("INSERT OR IGNORE INTO restoredFiles VALUES(?,?,?,?)");
  const unmark = db.query("DELETE FROM restoredFiles WHERE scope=? AND thread=? AND id=? AND path=?");
  const intent = db.query("INSERT OR IGNORE INTO restoreIntents VALUES(?,?,?,?)");
  const clearIntent = db.query(
    "DELETE FROM restoreIntents WHERE scope=? AND thread=? AND id=? AND path=?",
  );
  const intents = db.query<{ path: string }, [string, string, string]>(
    "SELECT path FROM restoreIntents WHERE scope=? AND thread=? AND id=?",
  );
  function plan(thread: string, id: string, path: string | null, target: "before" | "after") {
    if (active.size) throw Error("Wait for active turns to finish before restoring files.");
    if ((target !== "before" && target !== "after") || (path !== null && typeof path !== "string"))
      throw Error("Invalid restore request");
    const selected = turnChanges(thread, id).filter((row) => path === null || path === row.path);
    if (!selected.length) throw Error("No matching checkpoint");
    // Completing a partial batch must never reapply a previous restore. Its
    // files may have been edited since, and still belong to the separate Undo.
    const rows =
      target === "after"
        ? selected.filter((row) => row.restored)
        : path === null
          ? selected.filter((row) => !row.restored)
          : selected;
    if (!rows.length) throw Error("No matching restore");
    return { rows, ...workspace.planCheckpoint(rows, target) };
  }
  function turnChanges(thread: string, id: string): TurnChange[] {
    const restored = new Set(
      db
        .query<{ path: string }, [string, string, string]>(
          "SELECT path FROM restoredFiles WHERE scope=? AND thread=? AND id=?",
        )
        .all(scope, thread, id)
        .map((row) => row.path),
    );
    const rows = db
      .query<TurnChange, [string, string, string]>(
        "SELECT path,before,after,version,createMode FROM turnChanges LEFT JOIN checkpointModes USING(scope,thread,id,path) WHERE scope=? AND thread=? AND id=? ORDER BY path",
      )
      .all(scope, thread, id);
    const pending = new Set(intents.all(scope, thread, id).map((row) => row.path));
    for (const row of rows) {
      if (restored.has(row.path)) row.restored = true;
      else if (pending.has(row.path)) row.pendingRestore = true;
    }
    return rows;
  }
  const events = db.query<RecordRow, [string, string, string, number]>(
    "SELECT sequence,time,payload FROM turnEvents WHERE scope=? AND thread=? AND id=? AND sequence>? ORDER BY sequence LIMIT 500",
  );
  function turnEvents(thread: string, id: string, after = 0): TurnEvent[] {
    return events
      .all(scope, thread, id, after)
      .map(({ sequence, time, payload }) => ({ sequence, time, event: JSON.parse(payload) }));
  }
  const drains = new Set<() => void>();
  const listeners = new Set<(thread: string, id: string) => void>();
  const recordCursor = db.query("INSERT OR REPLACE INTO turnCursors VALUES(?,?,?,?)");
  const recordPatches = db.query("INSERT OR REPLACE INTO turnPatches VALUES(?,?,?,?,?)");
  function turnPatches(thread: string, id: string): StepPatches[] {
    return db
      .query<{ step: string; files: string }, [string, string, string]>(
        "SELECT step,files FROM turnPatches WHERE scope=? AND thread=? AND id=? ORDER BY rowid",
      )
      .all(scope, thread, id)
      .map(({ step, files }) => ({ step, files: JSON.parse(files) }));
  }
  function notifyFollowers(thread: string, id: string) {
    for (const notify of listeners) notify(thread, id);
  }
  function append(thread: string, id: string, event: WireEvent) {
    // Keep only the last assistant message of a turn. It is no part of the replayed activity.
    if (event.type === "cursor") {
      recordCursor.run(scope, thread, id, event.value);
      return;
    }
    if (event.type === "patches") {
      const files = event.value.files.map((file) =>
        holdsCredentials(file.path) || (file.patch?.length ?? 0) > MAX_PATCH
          ? { ...file, patch: null }
          : file,
      );
      recordPatches.run(scope, thread, id, event.value.step, JSON.stringify(files));
      return;
    }
    const time = event.type === "end" || event.type === "error" ? event.finishedAt : undefined;
    const payload = JSON.stringify(event);
    insert.run(scope, thread, id, time ?? Date.now(), payload);
    if (event.type === "session") recordSession.run(event.value, scope, thread, id);
    return payload;
  }
  const clearBaseline = db.query("DELETE FROM turnBaselines WHERE scope=? AND thread=? AND id=?");
  let closed = false;
  const recoverCheckpoints = Effect.fn("TurnJournal.recoverCheckpoints")(function* (root: string) {
    const interrupted = yield* persist("journal.baselines", () =>
      db
        .query<{ thread: string; id: string; baseline: string }, [string]>(
          "SELECT b.thread,b.id,b.baseline FROM turnBaselines b JOIN turns t USING(scope,thread,id) WHERE b.scope=? AND t.status='interrupted'",
        )
        .all(scope),
    );
    if (!interrupted.length) return;
    const after = yield* snapshotEffect(root, workspace, AbortSignal.timeout(4500)).pipe(
      Effect.catch(() => Effect.succeed(null)),
    );
    if (closed || !after) return;
    for (const row of interrupted) {
      const baseline = yield* persist("journal.decodeBaseline", () => JSON.parse(row.baseline));
      const review = changes(
        {
          files: new Map(baseline.files),
          paths: new Set(baseline.paths),
          incomplete: baseline.incomplete,
        },
        after,
      );
      yield* persist("journal.recoverCheckpoint", () =>
        db.transaction(() => {
          if (!clearBaseline.run(scope, row.thread, row.id).changes) return;
          for (const f of review.files) recordChange(row.thread, row.id, f);
          finish.run(
            "interrupted",
            "Compared at next workspace open. " + review.coverage,
            scope,
            row.thread,
            row.id,
          );
        })(),
      );
    }
  });
  const end = db.transaction(
    (
      thread: string,
      id: string,
      event: WireEvent,
      status: TurnSummary["status"],
      coverage: string,
      files: TurnChange[],
    ) => {
      for (const f of files) recordChange(thread, id, f);
      append(thread, id, event);
      finish.run(status, coverage, scope, thread, id);
    },
  );
  const interrupted = {
    type: "error",
    value: "Interrupted when the workspace closed. Send another message to continue.",
  } satisfies WireEvent;
  const payloads = db.query<{ payload: string }, [string, string, string]>(
    "SELECT payload FROM turnEvents WHERE scope=? AND thread=? AND id=? ORDER BY sequence",
  );
  const active = new Map<string, string>();
  // A failed terminal transaction rolls back its event as well. If SQLite still refuses
  // writes, keep followers and recovery consistent until close retries or startup repairs it.
  type Interruption = WireEvent & { type: "error" };
  const unsaved = new Map<string, { thread: string; id: string; event: Interruption }>();
  const key = (thread: string, id: string) => JSON.stringify([thread, id]);
  const stillRunning = db.query(
    "SELECT 1 FROM turns WHERE scope=? AND thread=? AND id=? AND status='running'",
  );
  function interrupt(thread: string, id: string, event: Interruption = recordingFailed) {
    try {
      // The thread may have been forgotten or rewound before the retry.
      if (stillRunning.get(scope, thread, id))
        end(thread, id, event, "interrupted", "No final checkpoint.", []);
      unsaved.delete(key(thread, id));
    } catch {
      unsaved.set(key(thread, id), { thread, id, event });
    } finally {
      if (active.get(thread) === id) active.delete(thread);
      notifyFollowers(thread, id);
    }
  }
  for (const row of db
    .query<Row, [string]>("SELECT * FROM turns WHERE scope=? AND status='running'")
    .all(scope)) {
    interrupt(row.thread, row.id, interrupted);
  }
  // Rebuild from committed pages, then wait for appends. No provider is launched here.
  const hasTurn = (thread: string, id: string) =>
    !!db.query("SELECT 1 FROM turns WHERE scope=? AND thread=? AND id=?").get(scope, thread, id);
  function follow(thread: string, id: string) {
    if (typeof thread !== "string" || typeof id !== "string" || !hasTurn(thread, id))
      throw Error("Unknown turn");
    const encoder = new TextEncoder();
    let cursor = 0;
    let cancelled = false;
    let wake: (() => void) | undefined;
    const notify = (owner: string, turn: string) => {
      if (thread === owner && id === turn) wake?.();
    };
    let controller: ReadableStreamDefaultController<Uint8Array>;
    function detach() {
      cancelled = true;
      drains.delete(drain);
      listeners.delete(notify);
      wake?.();
    }
    function page() {
      // The journal already stores one JSON object per line. Only the last
      // event can close this page, even when it contains hundreds of tools.
      const rows = events.all(scope, thread, id, cursor);
      const last = rows.at(-1);
      const type = last && (JSON.parse(last.payload) as WireEvent).type;
      if (last) {
        cursor = last.sequence;
        controller.enqueue(encoder.encode(rows.map((row) => row.payload).join("\n") + "\n"));
      }
      if (type === "error" || type === "end" || (!last && active.get(thread) !== id)) {
        const failed = unsaved.get(key(thread, id));
        if (failed) controller.enqueue(encoder.encode(JSON.stringify(failed.event) + "\n"));
        detach();
        controller.close();
      }
      return !!last;
    }
    // A delayed pull cannot access the database after host teardown. Queue the
    // last committed pages synchronously, including any interrupted turn.
    function drain() {
      while (!cancelled && page()) {}
    }
    return new ReadableStream<Uint8Array>({
      start(output) {
        controller = output;
        drains.add(drain);
      },
      pull() {
        // Reading the final page and registering the listener are one synchronous step.
        // Resume after append's SQLite transaction has committed.
        const pull = Effect.callback<void, PersistenceError>((resume) => {
          try {
            const read = !cancelled && page();
            if (read || cancelled) {
              resume(Effect.void);
              return;
            }
            wake = () => queueMicrotask(() => resume(Effect.void));
            listeners.add(notify);
          } catch (cause) {
            detach();
            resume(Effect.fail(new PersistenceError({ operation: "journal.follow", cause })));
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              listeners.delete(notify);
              wake = undefined;
            }),
          ),
        );
        return Effect.runPromise(
          Effect.gen(function* () {
            while (!cancelled) {
              const before = cursor;
              yield* pull;
              if (cursor !== before) return;
            }
          }).pipe(Effect.mapError((failure) => failure.cause)),
        );
      },
      cancel: detach,
    });
  }
  const start = (job: Job) =>
    persist("journal.start", () => {
      const id = job.turnId ?? crypto.randomUUID();
      if (
        typeof id !== "string" ||
        !id ||
        id.length > 128 ||
        typeof job.id !== "string" ||
        (job.userText !== undefined && typeof job.userText !== "string")
      )
        throw Error("Invalid turn");
      // Never log promptFor context, editor attachments, images or the provider's raw input.
      const startedAt = Date.now();
      db.run("INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?,?,?)", [
        scope,
        job.id,
        id,
        job.provider,
        job.access,
        job.userText ?? "",
        startedAt,
        "running",
        job.sessionId ?? null,
        job.access === "read-only" ? "Read-only turn." : "Recording changes…",
        Number(job.userText !== undefined),
        job.account ?? null,
      ]);
      active.set(job.id, id);
      return {
        id,
        startedAt,
        baseline: (before: Snapshot) =>
          persist("journal.baseline", () => {
            if (active.get(job.id) !== id) return;
            db.run("INSERT INTO turnBaselines VALUES(?,?,?,?)", [
              scope,
              job.id,
              id,
              JSON.stringify({
                files: [...before.files],
                paths: [...before.paths],
                incomplete: before.incomplete,
              }),
            ]);
          }),
        append: (event: WireEvent) =>
          persist("journal.append", () => {
            if (active.get(job.id) !== id) return;
            const payload = append(job.id, id, event);
            if (payload) notifyFollowers(job.id, id);
            return payload;
          }),
        /** Keeps the output of a command that is too long for its step. */
        keepOutput: (step: string, output: OutputFrame) =>
          persist("journal.output", () => {
            if (active.get(job.id) === id)
              db.run("INSERT OR REPLACE INTO commandOutputs VALUES(?,?,?,?,?)", [
                ...[scope, job.id, id, step, JSON.stringify(output)],
              ]);
          }),
        fail: () =>
          Effect.sync(() => {
            if (active.get(job.id) === id) interrupt(job.id, id);
          }),
        finish: (
          event: WireEvent,
          status: TurnSummary["status"],
          coverage: string,
          files: TurnChange[],
        ) =>
          persist("journal.finish", () => {
            if (active.get(job.id) !== id) return;
            try {
              db.transaction(() => {
                end(job.id, id, event, status, coverage, files);
                clearBaseline.run(scope, job.id, id);
              })();
            } catch (cause) {
              interrupt(job.id, id);
              throw cause;
            }
            active.delete(job.id);
            notifyFollowers(job.id, id);
          }),
      };
    });
  // Brings the saved threads of this checkout up to date with its journal. A turn whose
  // thread was never saved gets a thread that belongs to `owner`. It changes the list, where a
  // thread that is behind gives way to a newer copy, and never the saved threads in it.
  const readEvents = (thread: string, id: string, after = 0) =>
    persist("journal.events", () => turnEvents(thread, id, after));
  const pendingTurns = () =>
    persist("journal.pending", () => {
      const rows = pending.all(scope);
      for (const row of rows) if (unsaved.has(key(row.thread, row.id))) row.status = "interrupted";
      return rows;
    });
  const recover = Effect.fn("TurnJournal.recover")(function* (
    threads: Thread[],
    owner: Pick<Thread, "project" | "worktree">,
  ) {
    for (const [at, thread] of threads.entries()) {
      const access = savedAccess(thread.access, thread.provider);
      if (access !== thread.access) threads[at] = { ...thread, access };
    }
    for (const turn of yield* pendingTurns()) {
      const at = threads.findIndex((t) => t.id === turn.thread);
      let thread: Thread;
      if (at >= 0) thread = threads[at] = { ...threads[at], messages: threads[at].messages.slice() };
      else {
        thread = {
          ...owner,
          id: turn.thread,
          provider: turn.provider,
          ...accountOf(turn),
          access: "approval-required",
          model: "",
          title: titleSeed(turn.userText),
          messages: [],
          tabs: [],
          active: "",
          pinned: false,
          settled: false,
          updated: turn.started,
          createdAt: turn.started,
          draft: "",
        };
        threads.unshift(thread);
      }
      const steps = new Map<string, NonNullable<Message["steps"]>[number]>();
      const statuses: NonNullable<Message["providerStatuses"]> = [];
      let usage: Message["usage"],
        context: Message["context"],
        limit: Message["limit"],
        tasks: Message["tasks"],
        goal: Message["goal"],
        fresh: Message["fresh"],
        finishedAt = turn.started;
      let answer: ReplyText = {
        text: "",
        answerStepIndex: undefined,
        workMessages: undefined,
        answerWorkIndex: undefined,
      };
      const fallback = unsaved.get(key(turn.thread, turn.id))?.event;
      let error = fallback?.value ?? "",
        stoppedByUser = fallback?.stoppedByUser ?? false,
        cursor = 0;
      for (;;) {
        const page = yield* readEvents(turn.thread, turn.id, cursor);
        for (const { event, sequence, time } of page) {
          finishedAt = time;
          // A subagent's steps stay in the journal and out of the thread's own work.
          if (event.type === "tool" && !event.value.agent) steps.set(event.value.id, event.value);
          if (event.type === "tasks") tasks = event.value;
          if (event.type === "goal") goal = event.value;
          if (event.type === "usage") usage = event.value;
          if (event.type === "context") context = { ...context, ...event.value };
          if (event.type === "limit") limit = event.value;
          if (event.type === "status" && event.value === NEW_SESSION) fresh = true;
          if (
            event.type === "status" &&
            (event.value === "running" || event.value === "done" || event.value === "reasoning")
          )
            statuses.push(event.value);
          cursor = sequence;
          if (event.type === "text") answer = appendReplyText(answer, event, steps.size);
          if (event.type === "steer")
            answer = appendSteer(answer, event.value, steps.size, event.attachments);
          if (event.type === "error") {
            error = event.value;
            stoppedByUser =
              event.stoppedByUser ?? (turn.status === "interrupted" && error === "Stopped");
          }
        }
        if (page.length < 500) break;
      }
      const messages = thread.messages;
      if (!messages.length && thread.title === "New thread") thread.title = titleSeed(turn.userText);
      thread.updated = Math.max(thread.updated, finishedAt);
      const user = messages.find((m) => m.turnId === turn.id && m.role === "user");
      if (!user) {
        // The thread was last saved before this turn, so the turn ran on what the user picked last.
        if (thread.provider !== turn.provider || (thread.account ?? null) !== turn.account) {
          thread.provider = turn.provider;
          thread.account = turn.account ?? undefined;
          thread.model = "";
          thread.effort = thread.speed = thread.ultracode = undefined;
          thread.sessionId = thread.resumeSessionAt = undefined;
          thread.access = "approval-required";
        } else if (thread.access !== turn.access) thread.access = "approval-required";
        messages.push({
          role: "user",
          turnId: turn.id,
          text: turn.userText,
          ran: { provider: turn.provider, ...accountOf(turn), model: thread.model },
          ...(fresh ? { fresh } : {}),
        });
        delete thread.fresh;
        if (thread.draft === turn.userText) {
          thread.draft = "";
          thread.attachments = [];
        }
      }
      const reply = messages.find((m) => m.turnId === turn.id && m.role === "assistant");
      const activity =
        turn.status === "completed" && !steps.size
          ? statuses
          : statuses.filter((status) => status === "reasoning");
      const response: Message = {
        role: "assistant",
        turnId: turn.id,
        ...answer,
        steps: [...steps.values()].map((step) =>
          step.status === "running" && turn.status !== "running"
            ? { ...step, status: "interrupted" }
            : step,
        ),
        usage,
        ...(context ? { context } : {}),
        ...(tasks ? { tasks } : {}),
        ...(goal !== undefined ? { goal } : {}),
        providerStatuses: activity.length ? activity : undefined,
        createdAt: turn.started,
        finishedAt: turn.status === "running" ? undefined : finishedAt,
      };
      if (turn.status === "completed") response.text = completedText(response);
      if (reply)
        messages[messages.indexOf(reply)] = {
          ...{ ...reply, stepCount: undefined, sent: undefined },
          ...response,
        };
      else if (response.text || response.workMessages?.length || steps.size || turn.status === "running")
        messages.push(response);
      if (error && !messages.some((m) => m.turnId === turn.id && m.role === "error"))
        messages.push({
          role: "error",
          turnId: turn.id,
          text: error,
          createdAt: finishedAt,
          stoppedByUser,
          ...(limit ? { limit } : {}),
        });
      if (
        turn.session &&
        thread.provider === turn.provider &&
        (thread.account ?? null) === turn.account
      ) {
        if (thread.sessionId !== turn.session) thread.forkSession = undefined;
        thread.sessionId = turn.session;
        // A session event only says the provider started. Its session ends at the rewind
        // point once this later turn recorded a message of its own. Until then the saved
        // cursor must be sent again, or a plain resume could load the removed turns.
        // A later turn in another session has left the cursor's session behind.
        const cursor = thread.resumeSessionAt;
        if (
          cursor &&
          (yield* persist("journal.cursor", () => {
            const kept = cursorTurn.get(scope, thread.id, cursor);
            return (
              kept &&
              kept.started < turn.started &&
              (kept.session !== turn.session || ownCursor.get(scope, turn.thread, turn.id))
            );
          }))
        )
          thread.resumeSessionAt = undefined;
      }
    }
    // A rewind can finish before the client saves its shorter transcript.
    const removed = yield* persist("journal.rolledBack", () => rolledBack.all(scope));
    const gone = new Set(removed.map((row) => row.thread + "\n" + row.id));
    for (const [at, thread] of gone.size ? threads.entries() : []) {
      const messages = thread.messages.filter((m) => !gone.has(thread.id + "\n" + m.turnId));
      if (messages.length === thread.messages.length) continue;
      // The saved session still holds the removed turns. Start from the kept transcript.
      threads[at] = { ...thread, messages, sessionId: undefined, resumeSessionAt: undefined };
    }
    return threads;
  });
  const ownCursor = db.query("SELECT 1 FROM turnCursors WHERE scope=? AND thread=? AND id=?");
  const cursorTurn = db.query<{ started: number; session: string | null }, [string, string, string]>(
    `SELECT t.started,t.session FROM turnCursors c JOIN turns t USING(scope,thread,id)
      WHERE c.scope=? AND c.thread=? AND c.cursor=?`,
  );
  const rolledBack = db.query<{ thread: string; id: string }, [string]>(
    "SELECT thread,id FROM turns WHERE scope=? AND status='rolled_back'",
  );
  const liveTurns = db.query<{ id: string }, [string, string]>(
    "SELECT id FROM turns WHERE scope=? AND thread=? AND status!='rolled_back' ORDER BY started,rowid",
  );
  const rollBack = db.query(
    "UPDATE turns SET status='rolled_back',pending=0 WHERE scope=? AND thread=? AND id=?",
  );
  const comparing = db.query("SELECT 1 FROM turnBaselines WHERE scope=? AND thread=? AND id=?");
  // Only the newest kept turn can name the message to resume at. An older cursor
  // would also drop every kept turn after it from the provider history.
  const sessionHead = db.query<
    { provider: Provider; session: string | null; status: string; cursor: string | null },
    [string, string]
  >(
    `SELECT t.provider,t.session,t.status,c.cursor FROM turns t LEFT JOIN turnCursors c USING(scope,thread,id)
      WHERE t.scope=? AND t.thread=? AND t.status!='rolled_back'
      ORDER BY t.started DESC,t.rowid DESC LIMIT 1`,
  );
  const acknowledge = Effect.fn("TurnJournal.acknowledge")(function* (threads: Thread[]) {
    for (const turn of yield* pendingTurns()) {
      if (turn.status === "running" || unsaved.has(key(turn.thread, turn.id))) continue;
      const messages = threads.find((t) => t.id === turn.thread)?.messages;
      if (
        messages?.some(
          (m) =>
            m.turnId === turn.id &&
            (turn.status === "completed"
              ? m.role === "assistant" && !!m.finishedAt
              : m.role === "error"),
        )
      )
        yield* persist("journal.acknowledge", () => saved.run(scope, turn.thread, turn.id));
    }
  });
  const turns = (thread: string) =>
    persist("journal.turns", (): TurnSummary[] => {
      return db
        .query<Omit<Row, "thread" | "session">, [string, string]>(
          "SELECT id,provider,account,access,userText,started,status,coverage FROM turns WHERE scope=? AND thread=? ORDER BY started DESC,rowid DESC",
        )
        .all(scope, thread)
        .map(({ account, ...turn }) => ({
          ...turn,
          ...accountOf({ account }),
          ...(unsaved.has(key(thread, turn.id)) && {
            status: "interrupted" as const,
            coverage: "No final checkpoint.",
          }),
        }));
    });
  const journal = {
    start,
    activeTurns: () =>
      persist("journal.activeTurns", () => {
        return pending
          .all(scope)
          .filter((t) => t.status === "running" && active.get(t.thread) === t.id)
          .map((turn) => ({
            id: turn.id,
            thread: turn.thread,
            provider: turn.provider,
            ...accountOf(turn),
            access: turn.access,
            userText: turn.userText,
            started: turn.started,
          }));
      }),
    recover,
    recoverCheckpoints,
    acknowledge,
    turnEvents: readEvents,
    hasTurn: (thread: string, id: string) => persist("journal.hasTurn", () => hasTurn(thread, id)),
    follow: (thread: string, id: string) => persist("journal.follow", () => follow(thread, id)),
    keptOutput: (thread: string, id: string, step: string) =>
      persist("journal.keptOutput", (): OutputFrame | undefined => {
        const kept = db
          .query<{ output: string }, [string, string, string, string]>(
            "SELECT output FROM commandOutputs WHERE scope=? AND thread=? AND id=? AND step=?",
          )
          .get(scope, thread, id, step);
        return kept ? JSON.parse(kept.output) : undefined;
      }),
    /** The turns that ended with the app, until a saved state holds them. */
    cutShort: Effect.fn("TurnJournal.cutShort")(function* () {
      const result: CutTurn[] = [];
      for (const turn of yield* pendingTurns()) {
        if (turn.status !== "interrupted") continue;
        const events = yield* persist("journal.payloads", () =>
          payloads.all(scope, turn.thread, turn.id).map(({ payload }): WireEvent => JSON.parse(payload)),
        );
        const last = events.at(-1);
        if (last?.type !== "error" || last.value !== interrupted.value) continue;
        const { account, ...cut } = turn;
        result.push({ ...cut, ...accountOf({ account }), events, turns: yield* turns(turn.thread) });
      }
      return result;
    }),
    /** `stopped` names the threads whose turn the user had stopped by then. */
    close: (stopped: ReadonlySet<string> = new Set()) =>
      persist("journal.close", () => {
        closed = true;
        for (const { thread, id, event } of [...unsaved.values()]) interrupt(thread, id, event);
        for (const [thread, id] of active)
          interrupt(thread, id, stopped.has(thread) ? stoppedByUser : interrupted);
        for (const drain of drains) drain();
        return interrupted;
      }),
    turns,
    turnChanges: (thread: string, id: string) =>
      persist("journal.changes", () => turnChanges(thread, id)),
    turnPatches: (thread: string, id: string) =>
      persist("journal.patches", () => turnPatches(thread, id)),
    previewCheckpoint: (thread: string, id: string, path: string | null, target: "before" | "after") =>
      persist("journal.previewCheckpoint", () => {
        return plan(thread, id, path, target).writes;
      }),
    forgetPendingRestore: (thread: string, id: string, path: string) =>
      persist("journal.forgetPendingRestore", () => {
        if (active.size) throw Error("Wait for active turns to finish before changing restore history.");
        // Only clear the unfinished attempt. Never touch the file or a completed Undo record.
        if (typeof path !== "string" || !clearIntent.run(scope, thread, id, path).changes)
          throw Error("No matching interrupted restore");
        return true;
      }),
    restoreCheckpoint: Effect.fn("TurnJournal.restoreCheckpoint")(function* (
      thread: string,
      id: string,
      path: string | null,
      target: "before" | "after",
      expected?: string[],
      expectedPending?: string[],
    ) {
      const { rows, writes, remaining, apply } = yield* persist("journal.plan", () =>
        plan(thread, id, path, target),
      );
      if (
        expectedPending !== undefined &&
        JSON.stringify(expectedPending) !==
          JSON.stringify(rows.filter((r) => r.pendingRestore).map((r) => r.path))
      )
        return yield* Effect.fail(
          new PersistenceError({
            operation: "journal.restore",
            cause: Error("The restore history changed. Cancel and review the restore again."),
          }),
        );
      if (expected !== undefined && JSON.stringify(expected) !== JSON.stringify(writes))
        return yield* Effect.fail(
          new PersistenceError({
            operation: "journal.restore",
            cause: Error("The files to update changed. Cancel and review the restore again."),
          }),
        );
      // Commit intent before publishing. Retrying after a crash can reclaim our
      // completed writes without adopting unrelated files already at the target.
      if (target === "before")
        yield* persist("journal.intent", () =>
          db.transaction(() => {
            for (const name of writes) intent.run(scope, thread, id, name);
          })(),
        );
      const stages: string[] = [];
      yield* persist("journal.apply", () => {
        apply((file, name, identity, side) => {
          recordStage.run(scope, thread, id, file, name, identity, side, process.pid);
          stages.push(name);
        });
      }).pipe(
        Effect.catch((failure) =>
          Effect.gen(function* () {
            yield* persist("journal.cancelRestore", () =>
              db.transaction(() => {
                for (const name of stages) clearStage.run(scope, name);
                if (target === "before")
                  for (const name of writes)
                    if (!remaining.has(name)) clearIntent.run(scope, thread, id, name);
              })(),
            );
            return yield* Effect.fail(failure);
          }),
        ),
      );
      yield* persist("journal.commitRestore", () =>
        db.transaction(() => {
          for (const name of stages) clearStage.run(scope, name);
          const owned = new Set(intents.all(scope, thread, id).map((row) => row.path));
          for (const row of rows) {
            if (target === "after") unmark.run(scope, thread, id, row.path);
            else if (owned.has(row.path)) markRestored.run(scope, thread, id, row.path);
            clearIntent.run(scope, thread, id, row.path);
          }
        })(),
      );
      return true;
    }),
  };
  const rewindWith = (
    restoreOne: (thread: string, id: string) => Effect.Effect<boolean, PersistenceError>,
  ) =>
    Effect.fn("TurnJournal.rewind")(function* (
      thread: string,
      turn: string,
      restoreFiles: boolean,
      expected?: { turns: string[]; sessionId?: string },
    ) {
      const { result, restore, discard } = yield* persist("journal.planRewind", () => {
        if (
          typeof thread !== "string" ||
          typeof turn !== "string" ||
          typeof restoreFiles !== "boolean" ||
          (expected !== undefined &&
            (!Array.isArray(expected?.turns) ||
              (expected.sessionId !== undefined && typeof expected.sessionId !== "string")))
        )
          throw Error("Invalid rewind request");
        if (active.has(thread)) throw Error("Finish or stop pending turns before rewinding.");
        if (restoreFiles && active.size)
          throw Error("Wait for active turns to finish before restoring files.");
        const live = liveTurns.all(scope, thread).map((row) => row.id);
        const index = live.indexOf(turn);
        if (index < 0) throw Error("Unknown turn");
        const discard = live.slice(index);
        if (expected && JSON.stringify(expected.turns) !== JSON.stringify(discard))
          throw Error("The conversation changed. Select the message again.");
        // Rolling back first would leave the baseline behind and lose the turn's review.
        if (discard.some((id) => comparing.get(scope, thread, id)))
          throw Error("A stopped turn is still being compared. Reopen the project, then rewind.");
        // Plan every turn before the first write, newest first. A file changed by several
        // turns is checked against what the later turns will have put back by then.
        const result = new Map<string, string | null>();
        const restore: string[] = [];
        for (const id of restoreFiles ? discard.slice().reverse() : []) {
          const rows = turnChanges(thread, id).filter((row) => !row.restored);
          if (!rows.length) continue;
          if (rows.some((row) => row.pendingRestore))
            throw Error("Resume or forget the interrupted restore in Turn history before rewinding.");
          for (const row of rows) {
            const text = result.get(row.path);
            if (result.has(row.path) && text !== row.before && text !== row.after)
              throw Error("Conflict: " + row.path + " changed between turns");
          }
          workspace.planCheckpoint(
            rows.filter((row) => !result.has(row.path)),
            "before",
          );
          for (const row of rows) result.set(row.path, row.before);
          restore.push(id);
        }
        return { result, restore, discard };
      });
      for (const [index, id] of restore.entries()) {
        yield* restoreOne(thread, id).pipe(
          Effect.mapError((failure) =>
            !index
              ? failure
              : new PersistenceError({
                  operation: "journal.rewind",
                  cause: Error(
                    failure.message +
                      ". The conversation was not rewound. Undo the files already restored in Turn history.",
                  ),
                }),
          ),
        );
      }
      return yield* persist("journal.commitRewind", () => {
        db.transaction(() => {
          for (const id of discard) rollBack.run(scope, thread, id);
        })();
        const head = expected?.sessionId === undefined ? null : sessionHead.get(scope, thread);
        return {
          removed: [...result].filter(([, text]) => text === null).map(([path]) => path),
          ...(head?.cursor &&
          head.session === expected?.sessionId &&
          canResumeAt(head.provider, head.status)
            ? { resumeSessionAt: head.cursor }
            : {}),
        };
      });
    });
  return {
    ...journal,
    rewindWith,
    rewindThread: rewindWith((thread, id) => journal.restoreCheckpoint(thread, id, null, "before")),
  };
}

export const makeTurnJournal = (...args: Parameters<typeof prepareHistory>) =>
  persist("journal.prepare", () => prepareHistory(...args));

export class TurnJournal extends Context.Service<TurnJournal, ReturnType<typeof prepareHistory>>()(
  "w-code/TurnJournal",
) {
  static layer = (...args: Parameters<typeof prepareHistory>) =>
    Layer.effect(
      TurnJournal,
      Effect.gen(function* () {
        const journal = yield* makeTurnJournal(...args);
        yield* Effect.addFinalizer(() => Effect.orDie(journal.close()));
        return journal;
      }),
    );
}

export function history(...args: Parameters<typeof prepareHistory>) {
  return historyAdapter(syncResult(makeTurnJournal(...args)));
}

export function historyAdapter(journal: TurnJournal["Service"]) {
  const api = {
    start(job: Job) {
      const turn = syncResult(journal.start(job));
      return {
        id: turn.id,
        startedAt: turn.startedAt,
        baseline: syncMethod(turn.baseline),
        append: syncMethod(turn.append),
        keepOutput: syncMethod(turn.keepOutput),
        fail: syncMethod(turn.fail),
        finish: syncMethod(turn.finish),
      };
    },
    recoverCheckpoints: asyncMethod(journal.recoverCheckpoints),
    activeTurns: syncMethod(journal.activeTurns),
    recover: syncMethod(journal.recover),
    acknowledge: syncMethod(journal.acknowledge),
    turnEvents: syncMethod(journal.turnEvents),
    hasTurn: syncMethod(journal.hasTurn),
    follow: syncMethod(journal.follow),
    keptOutput: syncMethod(journal.keptOutput),
    cutShort: syncMethod(journal.cutShort),
    close: syncMethod(journal.close),
    turns: syncMethod(journal.turns),
    turnChanges: syncMethod(journal.turnChanges),
    turnPatches: syncMethod(journal.turnPatches),
    previewCheckpoint: syncMethod(journal.previewCheckpoint),
    forgetPendingRestore: syncMethod(journal.forgetPendingRestore),
    restoreCheckpoint: syncMethod(journal.restoreCheckpoint),
  };
  const restore = api.restoreCheckpoint;
  const rewindThread = journal.rewindWith((thread, id) =>
    api.restoreCheckpoint === restore
      ? journal.restoreCheckpoint(thread, id, null, "before")
      : persist("journal.restore", () => api.restoreCheckpoint(thread, id, null, "before")),
  );
  return Object.assign(api, { rewindThread: syncMethod(rewindThread) });
}
