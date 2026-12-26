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
  const waiters = new Set<() => void>();
  // The workbench needs a turn until its saved state holds the turn's end.
  let turns: AgentTurn[] = [];
  /** The turns agents started that still run, and the thread of each. */
  const working = new Map<string, string>();
  const tasks = delegatedTasks(db);
  /** The threads that are being handed results. */
  const reporting = new Set<string>();
  function changed() {
    version++;
    for (const wake of waiters) wake();
    waiters.clear();
    return version;
  }

  /**
   * Starts a turn with `prompt` and returns its id once it runs. A `created` thread is saved with it, and
   * so is what `claim` writes. A `wake` is a turn the agent of the thread already began, so it counts to
   * no limit.
   */
  async function start(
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
    if (closed) throw Error("Workspace closed");
    if (working.size >= maxAgentRuns && !wake)
      throw Error(
        `Agents and scripts already started ${maxAgentRuns} runs that still work. Wait for one to finish.`,
      );
    const workspace = deps.rootOf(thread);
    if (!workspace) throw Error("The thread's project is no longer open.");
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
      prompt: promptFor(sessionId ? thread : deps.whole(thread), prompt),
      userText: prompt,
      prepareWorkspace: !thread.messages.length && !sessionId,
    };
    if (!wake) working.set(turnId, id);
    let response;
    try {
      response = await deps.run(
        job,
        () => {
          if (created) saveSeed.run(id, project, JSON.stringify(thread));
          claim?.(turnId);
        },
        wake,
      );
    } catch (error) {
      working.delete(turnId);
      throw error;
    }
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
    void response.body?.cancel();
    return turnId;
  }

  const find = async (id: string) => (await deps.threads()).find((item) => item.id === id);
  /** Writes down how the turn of a task ended. */
  async function settle(task: Delegate) {
    const { turn } = task;
    const thread = await find(task.thread).catch(() => undefined);
    // Meanwhile the thread can have gone on with the task.
    if (closed || task.ending || task.turn !== turn || tasks.get(task.thread) !== task) return;
    tasks.settle(task, endingOf(thread, turn));
  }

  /**
   * Starts a turn in `parent` with the results it has not seen, once all its tasks are done. A
   * parent that still works asks for them itself, and one the user stopped is left alone.
   */
  async function report(parent: string) {
    const ready = () => {
      const waiting = tasks.of(parent).filter((item) => !item.collected);
      const idle = !closed && !deps.running(parent) && !reporting.has(parent);
      return idle && waiting.length && waiting.every((item) => item.ending) ? waiting : [];
    };
    if (!ready().length) return;
    const thread = await find(parent);
    const waiting = ready();
    // The user's own follow-up comes first. Its end brings this back here.
    if (!thread || thread.archivedAt || (thread.queue?.length && !thread.queueHeld) || !waiting.length)
      return;
    if (thread.messages.at(-1)?.role !== "assistant") return;
    const results = waiting.map((item) => `## ${item.title}\n\n${describe(item.ending!)}`);
    const heading =
      waiting.length === 1 ? "The delegated task is done." : "The delegated tasks are done.";
    reporting.add(parent);
    await start(thread, [heading, ...results].join("\n\n"), waiting[0].title, {
      fromThread: waiting[0].thread,
      claim: () => tasks.collect(waiting),
    }).finally(() => reporting.delete(parent));
  }
  const tell = (parent: string) =>
    void report(parent).catch((error) => {
      if (!closed) console.error("Could not hand over the results of delegated tasks.", error);
    });
  function stop(task: Delegate) {
    if (task.ending) return;
    if (deps.running(task.thread)) deps.cancel(task.thread);
    else if (task.cut) tasks.settle(task, { outcome: "stopped", text: "" });
  }

  return {
    start,
    /** Starts `thread` as a task of `parent`. */
    async delegate(parent: string, thread: Thread, prompt: string, from: string, created = true) {
      const { id, title } = thread;
      const claim = (turn: string) =>
        tasks.add({ thread: id, parent, title, started: Date.now(), turn });
      await start(thread, prompt, from, { fromThread: parent, created, claim });
      return tasks.get(id)!;
    },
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
    steer: (thread: string, text: string) => deps.steer(thread, { text, prompt: text }),
    stopDelegates(parent: string) {
      if (closed) return;
      const mine = tasks.of(parent);
      tasks.collect(mine);
      mine.forEach(stop);
    },
    /** Called when any turn ended, whoever started it. */
    async ended(thread: string) {
      // What the app cuts off by closing stays open, and the next start goes on with it.
      if (closed) return;
      for (const [turn, owner] of working) if (owner === thread) working.delete(turn);
      const task = tasks.get(thread);
      if (task && !task.ending && !task.cut) {
        await settle(task);
        tell(task.parent);
      }
      tell(thread);
    },
    /**
     * Picks up the tasks the last close of the app left behind. `goesOn` names the threads that
     * can go on with their cut turn, or is absent when the user wants nothing to start by itself.
     */
    async recover(goesOn: (threads: Thread[]) => string[] | undefined) {
      const known = tasks.all();
      if (!known.some((task) => !task.collected || !task.ending)) return;
      const threads = await deps.threads();
      const able = goesOn(threads);
      for (const task of known.filter((task) => task.cut && !task.ending)) {
        const thread = able?.includes(task.thread) && threads.find((item) => item.id === task.thread);
        const from = threads.find((item) => item.id === task.parent)?.title ?? "Another thread";
        const claim = (turn: string) => void tasks.resume(task.thread, turn);
        const started =
          thread &&
          !task.collected &&
          (await start(thread, CONTINUE_PROMPT, from, { claim }).then(
            () => true,
            () => false,
          ));
        if (!started) await settle(task);
      }
      if (able) for (const parent of new Set(known.map((task) => task.parent))) tell(parent);
    },
    /** Wakes whoever waits for `events` and returns the new version. */
    changed,
    async events(seen: number) {
      if (!closed && version <= seen) await new Promise<void>((resolve) => waiters.add(resolve));
      return { version, turns };
    },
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
      for (const wake of waiters) wake();
      waiters.clear();
    },
  };
}
const isEnd = (message: Message) =>
  message.role === "error" || (message.role === "assistant" && !!message.finishedAt);
