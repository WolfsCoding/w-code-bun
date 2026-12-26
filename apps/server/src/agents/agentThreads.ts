import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Scope from "effect/Scope";
import { attempt, io, originalError, refuse, threadMethod } from "../threads/threadEffects";
import type { Database } from "bun:sqlite";
import type { AgentTurn, Job, Message, Project, SteerMessage, Thread } from "@w-code/contracts";
import { promptFor } from "@w-code/contracts/handoff";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { delegatedTasks, describe, endingOf, type Delegate } from "./delegatedTasks";

type Deps = {
  /**
   * Starts a turn as the workbench does. `claim` runs in the transaction that records the turn,
   * so a new thread and its first turn are saved together or not at all.
   */
  run: (job: Job, claim?: () => void, wake?: boolean) => Promise<Response>;
  running: (thread: string) => boolean;
  steer: (thread: string, message: SteerMessage) => Promise<boolean>;
  cancel: (thread: string) => void;
  /** The saved threads of the open projects, brought up to date with the turn journals. */
  threads: () => Promise<Thread[]>;
  /** A thread with all its tool calls. */
  whole: (thread: Thread) => Thread;
  rootOf: (thread: Thread) => string | undefined;
};

/** Turns that agents started and that still run. One agent in a loop must not start hundreds. */
export const maxAgentRuns = 8;

/**
 * The threads and turns agents start. The host starts them, and the workbench picks them up from
 * `events`. A new thread is kept here until a saved state holds it.
 */
export function agentThreads(db: Database, deps: Deps) {
  db.run(
    "CREATE TABLE IF NOT EXISTS agentThreads(thread TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL)",
  );
  const seeds = db.query<{ project: string; data: string }, []>(
    "SELECT project,data FROM agentThreads ORDER BY rowid",
  );
  const saveSeed = db.query("INSERT INTO agentThreads VALUES(?,?,?)");
  const seeded = db.query<{ thread: string }, []>("SELECT thread FROM agentThreads");
  const dropSeed = db.query("DELETE FROM agentThreads WHERE thread=?");

  let version = 0;
  let closed = false;
  const lifetime = Scope.makeUnsafe();
  let notification = Deferred.makeUnsafe<void>();
  // The workbench needs a turn until its saved state holds the turn's end.
  let turns: AgentTurn[] = [];
  /** The turns agents started that still run, and the thread of each. */
  const working = new Map<string, string>();
  const tasks = delegatedTasks(db);
  /** The threads that are being handed results. */
  const reporting = new Set<string>();
  function changed() {
    version++;
    Deferred.doneUnsafe(notification, Exit.void);
    notification = Deferred.makeUnsafe<void>();
    return version;
  }

  /**
   * Starts a turn with `prompt` and returns its id once it runs. A `created` thread is saved with it, and
   * so is what `claim` writes. A `wake` is a turn the agent of the thread already began, so it counts to
   * no limit.
   */
  const start = Effect.fn("AgentThreads.start")(function* (
    thread: Thread,
    prompt: string,
    from: string,
    {
      fromThread,
      created = false,
      wake = false,
      claim,
    }: { fromThread?: string; created?: boolean; wake?: boolean; claim?: (turn: string) => void } = {},
  ) {
    if (closed) return yield* refuse("Workspace closed");
    if (working.size >= maxAgentRuns && !wake)
      return yield* refuse(
        `Agents and scripts already started ${maxAgentRuns} runs that still work. Wait for one to finish.`,
      );
    const workspace = yield* attempt("locate the thread", () => deps.rootOf(thread));
    if (!workspace) return yield* refuse("The thread's project is no longer open.");
    const { id, project, provider, account, model, effort, access, fresh, sessionId, folders } = thread;
    const turnId = crypto.randomUUID();
    const job: Job = {
      id,
      workspace,
      project,
      turnId,
      provider,
      account,
      model,
      effort,
      agentOptions: thread.agentOptions,
      access,
      fresh,
      sessionId,
      forkSession: sessionId ? thread.forkSession : undefined,
      speed: thread.speed,
      ultracode: thread.ultracode,
      resumeSessionAt: sessionId ? thread.resumeSessionAt : undefined,
      folders,
      prompt: yield* attempt("prepare the prompt", () =>
        promptFor(sessionId ? thread : deps.whole(thread), prompt),
      ),
      userText: prompt,
      prepareWorkspace: !thread.messages.length && !sessionId,
    };
    if (!wake) working.set(turnId, id);
    // The host commits the turn and the seed in one transaction. Once submitted,
    // a disconnected tool must not lose the event or release a live run's slot.
    const response = yield* io("start a turn", () =>
      deps.run(
        job,
        () => {
          if (created) saveSeed.run(id, project, JSON.stringify(thread));
          claim?.(turnId);
        },
        wake,
      ),
    ).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          working.delete(turnId);
        }),
      ),
    );
    const started = Date.now();
    turns.push({
      id: turnId,
      thread: id,
      workspace,
      provider,
      account,
      access,
      userText: prompt,
      started,
      from,
      fromThread,
    });
    changed();
    // The journal keeps the answer, and `ended` says when it is there.
    void response.body?.cancel().catch(() => {});
    return turnId;
  }, Effect.uninterruptible);

  const read = io("read threads", () => deps.threads());
  const find = (id: string) => Effect.map(read, (threads) => threads.find((item) => item.id === id));
  /** Writes down how the turn of a task ended. */
  const settle = Effect.fn("AgentThreads.settle")(function* (task: Delegate) {
    if (closed) return;
    const { turn } = task;
    const thread = yield* Effect.catch(find(task.thread), () => Effect.succeed(undefined));
    // Meanwhile the thread can have gone on with the task.
    if (closed || task.ending || task.turn !== turn || tasks.get(task.thread) !== task) return;
    yield* attempt("save the task result", () => tasks.settle(task, endingOf(thread, turn)));
  });

  /**
   * Starts a turn in `parent` with the results it has not seen, once all its tasks are done. A
   * parent that still works asks for them itself, and one the user stopped is left alone.
   */
  const report = Effect.fn("AgentThreads.report")(function* (parent: string) {
    const ready = () => {
      const waiting = tasks.of(parent).filter((item) => !item.collected);
      const idle = !closed && !deps.running(parent) && !reporting.has(parent);
      return idle && waiting.length && waiting.every((item) => item.ending) ? waiting : [];
    };
    if (!ready().length) return;
    const thread = yield* find(parent);
    const waiting = ready();
    // The user's own follow-up comes first. Its end brings this back here.
    if (!thread || thread.archivedAt || (thread.queue?.length && !thread.queueHeld) || !waiting.length)
      return;
    if (thread.messages.at(-1)?.role !== "assistant") return;
    const results = waiting.map((item) => `## ${item.title}\n\n${describe(item.ending!)}`);
    const heading =
      waiting.length === 1 ? "The delegated task is done." : "The delegated tasks are done.";
    reporting.add(parent);
    yield* start(thread, [heading, ...results].join("\n\n"), waiting[0].title, {
      fromThread: waiting[0].thread,
      claim: () => tasks.collect(waiting),
    }).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          reporting.delete(parent);
        }),
      ),
    );
  });
  const tell = (parent: string) =>
    Effect.forkIn(
      report(parent).pipe(
        Effect.catch((error) =>
          Effect.sync(() => {
            if (!closed)
              console.error("Could not hand over the results of delegated tasks.", originalError(error));
          }),
        ),
      ),
      lifetime,
      { startImmediately: true },
    );
  function stop(task: Delegate) {
    if (task.ending) return;
    if (deps.running(task.thread)) deps.cancel(task.thread);
    else if (task.cut) tasks.settle(task, { outcome: "stopped", text: "" });
  }

  const delegate = Effect.fn("AgentThreads.delegate")(function* (
    parent: string,
    thread: Thread,
    prompt: string,
    from: string,
    created = true,
  ) {
    const { id, title } = thread;
    const claim = (turn: string) => tasks.add({ thread: id, parent, title, started: Date.now(), turn });
    yield* start(thread, prompt, from, { fromThread: parent, created, claim });
    return tasks.get(id)!;
  });

  return {
    start: threadMethod(start),
    delegate: threadMethod(delegate),
    delegates: tasks.of,
    done: tasks.done,
    collect: tasks.collect,
    stop,
    /** A turn began. It can be the user going on with a task that the app cut off. */
    began(thread: string, turn: string) {
      if (tasks.resume(thread, turn)) working.set(turn, thread);
    },
    senderOf: (turn?: string) => turns.find((item) => item.id === turn)?.from,
    isTask: (turn: string) => tasks.all().some((task) => task.turn === turn && !task.ending),
    /** Sends into the running turn. False when it takes no message now. */
    steer: threadMethod((thread: string, text: string) =>
      io("steer a turn", () => deps.steer(thread, { text, prompt: text })),
    ),
    stopDelegates(parent: string) {
      if (closed) return;
      const mine = tasks.of(parent);
      tasks.collect(mine);
      mine.forEach(stop);
    },
    /** Called when any turn ended, whoever started it. */
    ended: threadMethod(
      Effect.fn("AgentThreads.ended")(function* (thread: string) {
        // What the app cuts off by closing stays open, and the next start goes on with it.
        if (closed) return;
        for (const [turn, owner] of working) if (owner === thread) working.delete(turn);
        const task = tasks.get(thread);
        if (task && !task.ending && !task.cut) {
          yield* settle(task);
          yield* tell(task.parent);
        }
        yield* tell(thread);
      }),
    ),
    /**
     * Picks up the tasks the last close of the app left behind. `goesOn` names the threads that
     * can go on with their cut turn, or is absent when the user wants nothing to start by itself.
     */
    recover: threadMethod(
      Effect.fn("AgentThreads.recover")(function* (goesOn: (threads: Thread[]) => string[] | undefined) {
        const known = tasks.all();
        if (!known.some((task) => !task.collected || !task.ending)) return;
        const threads = yield* read;
        if (closed) return;
        const able = yield* attempt("identify resumable threads", () => goesOn(threads));
        for (const task of known) {
          if (closed) return;
          // A user may have resumed or removed another task while the previous one started.
          if (!task.cut || task.ending || tasks.get(task.thread) !== task) continue;
          const thread = able?.includes(task.thread) && threads.find((item) => item.id === task.thread);
          const from = threads.find((item) => item.id === task.parent)?.title ?? "Another thread";
          const claim = (turn: string) => void tasks.resume(task.thread, turn);
          const started =
            thread &&
            !task.collected &&
            (yield* Effect.isSuccess(start(thread, CONTINUE_PROMPT, from, { claim })));
          if (!started) yield* settle(task);
        }
        if (able && !closed)
          for (const parent of new Set(known.map((task) => task.parent))) yield* tell(parent);
      }),
    ),
    /** Wakes whoever waits for `events` and returns the new version. */
    changed,
    events: threadMethod(
      Effect.fn("AgentThreads.events")(function* (seen: number) {
        if (!closed && version <= seen) yield* Deferred.await(notification);
        return { version, turns };
      }),
    ),
    unsaved(projects: Project[]): Thread[] {
      const ids = new Set(projects.map((project) => project.id));
      return seeds.all().flatMap((seed) => (ids.has(seed.project) ? [JSON.parse(seed.data)] : []));
    },
    /** Called in the transaction that saves these threads. */
    delivered(threads: Thread[]) {
      const ended = new Set<string>();
      const waiting = new Set(seeded.all().map((seed) => seed.thread));
      for (const thread of threads) {
        if (waiting.has(thread.id)) dropSeed.run(thread.id);
        for (const message of turns.length ? thread.messages : [])
          if (message.turnId && isEnd(message)) ended.add(message.turnId);
      }
      if (ended.size) turns = turns.filter((turn) => !ended.has(turn.id));
    },
    forget(thread: string) {
      dropSeed.run(thread);
      turns = turns.filter((turn) => turn.thread !== thread);
      tasks.forget(thread);
    },
    close() {
      closed = true;
      Deferred.doneUnsafe(notification, Exit.void);
      Effect.runFork(Scope.close(lifetime, Exit.void));
    },
  };
}
const isEnd = (message: Message) =>
  message.role === "error" || (message.role === "assistant" && !!message.finishedAt);
