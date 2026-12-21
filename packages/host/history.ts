import type { Database } from "bun:sqlite";
import type { Job, Message, State, TurnEvent, TurnChange, TurnSummary, WireEvent } from "../protocol";
import type { Workspace } from "../workspace";

type Row = TurnSummary & { thread: string; session: string | null };
type RecordRow = { sequence: number; time: number; payload: string };

// A host has one canonical project and frontend scope, selected before accepting any requests.
export function history(db: Database, scope: string, workspace: Workspace) {
  db.exec(`
    CREATE TABLE IF NOT EXISTS turns(
      scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL,
      provider TEXT NOT NULL, access TEXT NOT NULL, userText TEXT NOT NULL, started INTEGER NOT NULL,
      status TEXT NOT NULL, session TEXT, coverage TEXT NOT NULL, pending INTEGER NOT NULL,
      PRIMARY KEY(scope,thread,id));
    CREATE TABLE IF NOT EXISTS turnEvents(
      sequence INTEGER PRIMARY KEY, scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL,
      time INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE INDEX IF NOT EXISTS eventStream ON turnEvents(scope,thread,id,sequence);
    CREATE TABLE IF NOT EXISTS turnChanges(
      scope TEXT NOT NULL, thread TEXT NOT NULL, id TEXT NOT NULL, path TEXT NOT NULL,
      before TEXT, after TEXT, version TEXT, PRIMARY KEY(scope,thread,id,path));
  `);
  const pending = db.query<Row, [string]>(
    "SELECT * FROM turns WHERE scope=? AND pending=1 ORDER BY started,rowid",
  );
  const saved = db.query("UPDATE turns SET pending=0 WHERE scope=? AND thread=? AND id=?");
  const insert = db.query("INSERT INTO turnEvents(scope,thread,id,time,payload) VALUES(?,?,?,?,?)");
  const recordSession = db.query("UPDATE turns SET session=? WHERE scope=? AND thread=? AND id=?");
  const finish = db.query("UPDATE turns SET status=?,coverage=? WHERE scope=? AND thread=? AND id=?");
  const writeFile = db.query("INSERT INTO turnChanges VALUES(?,?,?,?,?,?,?)");
  const events = db.query<RecordRow, [string, string, string, number]>(
    "SELECT sequence,time,payload FROM turnEvents WHERE scope=? AND thread=? AND id=? AND sequence>? ORDER BY sequence LIMIT 500",
  );
  function turnEvents(thread: string, id: string, after = 0): TurnEvent[] {
    return events
      .all(scope, thread, id, after)
      .map(({ sequence, time, payload }) => ({ sequence, time, event: JSON.parse(payload) }));
  }
  function append(thread: string, id: string, event: WireEvent) {
    insert.run(scope, thread, id, Date.now(), JSON.stringify(event));
    if (event.type === "session") recordSession.run(event.value, scope, thread, id);
  }
  const end = db.transaction(
    (
      thread: string,
      id: string,
      event: WireEvent,
      status: TurnSummary["status"],
      coverage: string,
      files: TurnChange[],
    ) => {
      for (const f of files) writeFile.run(scope, thread, id, f.path, f.before, f.after, f.version);
      append(thread, id, event);
      finish.run(status, coverage, scope, thread, id);
    },
  );
  const interrupted: WireEvent = {
    type: "error",
    value: "Interrupted when the workspace closed. Send another message to continue.",
  };
  for (const row of db
    .query<Row, [string]>("SELECT * FROM turns WHERE scope=? AND status='running'")
    .all(scope)) {
    end(row.thread, row.id, interrupted, "interrupted", "No final checkpoint.", []);
  }
  const active = new Map<string, string>();
  function start(job: Job) {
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
    db.run("INSERT INTO turns VALUES(?,?,?,?,?,?,?,?,?,?,?)", [
      scope,
      job.id,
      id,
      job.provider,
      job.access,
      job.userText ?? "",
      Date.now(),
      "running",
      job.sessionId ?? null,
      job.access === "read-only" ? "Read-only turn." : "Recording changes…",
      Number(job.userText !== undefined),
    ]);
    active.set(job.id, id);
    return {
      append(event: WireEvent) {
        if (active.get(job.id) === id) append(job.id, id, event);
      },
      finish(event: WireEvent, status: TurnSummary["status"], coverage: string, files: TurnChange[]) {
        if (active.get(job.id) !== id) return;
        end(job.id, id, event, status, coverage, files);
        active.delete(job.id);
      },
    };
  }
  function recover(state: State | null) {
    if (!state) return state;
    for (const turn of pending.all(scope)) {
      const thread = state.threads.find((t) => t.id === turn.thread);
      if (!thread || turn.status === "running") continue;
      let text = "",
        error = "",
        cursor = 0;
      for (;;) {
        const page = turnEvents(turn.thread, turn.id, cursor);
        for (const { event, sequence } of page) {
          cursor = sequence;
          if (event.type === "text") text += event.value;
          if (event.type === "error") error = event.value;
        }
        if (page.length < 500) break;
      }
      const messages = thread.messages;
      const user = messages.find((m) => m.turnId === turn.id && m.role === "user");
      if (!user) {
        messages.push({ role: "user", turnId: turn.id, text: turn.userText });
        if (thread.draft === turn.userText) thread.draft = "";
      }
      const reply = messages.find((m) => m.turnId === turn.id && m.role === "assistant");
      const response: Message = {
        role: "assistant",
        turnId: turn.id,
        text: text || (error ? "" : "Completed without a text response."),
      };
      if (reply) reply.text = response.text;
      else if (response.text) messages.push(response);
      if (error && !messages.some((m) => m.turnId === turn.id && m.role === "error"))
        messages.push({ role: "error", turnId: turn.id, text: error });
      if (turn.session && thread.provider === turn.provider) thread.sessionId = turn.session;
    }
    return state;
  }
  function acknowledge(state: State) {
    for (const turn of pending.all(scope)) {
      if (turn.status === "running") continue;
      const messages = state.threads.find((t) => t.id === turn.thread)?.messages;
      if (
        messages?.some(
          (m) =>
            m.turnId === turn.id &&
            (turn.status === "completed" ? m.role === "assistant" && !!m.text : m.role === "error"),
        )
      )
        saved.run(scope, turn.thread, turn.id);
    }
  }
  return {
    start,
    recover,
    acknowledge,
    turnEvents,
    close() {
      for (const [thread, id] of active)
        end(thread, id, interrupted, "interrupted", "No final checkpoint.", []);
      active.clear();
    },
    turns(thread: string): TurnSummary[] {
      return db
        .query<TurnSummary, [string, string]>(
          "SELECT id,provider,access,userText,started,status,coverage FROM turns WHERE scope=? AND thread=? ORDER BY started DESC,rowid DESC",
        )
        .all(scope, thread);
    },
    turnChanges(thread: string, id: string) {
      return db
        .query<TurnChange, [string, string, string]>(
          "SELECT path,before,after,version FROM turnChanges WHERE scope=? AND thread=? AND id=? ORDER BY path",
        )
        .all(scope, thread, id);
    },
    async restoreFile(thread: string, id: string, path: string) {
      if (active.size) throw Error("Wait for active turns to finish before restoring a file.");
      const row = db
        .query<TurnChange, [string, string, string, string]>(
          "SELECT * FROM turnChanges WHERE scope=? AND thread=? AND id=? AND path=?",
        )
        .get(scope, thread, id, path);
      if (row?.before == null) throw Error("No earlier text available.");
      return workspace.save(path, row.before, row.version);
    },
  };
}
