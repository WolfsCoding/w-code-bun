import type { Database } from "bun:sqlite";
import type { AgentTurn, Job, Message, Project, SteerMessage, Thread, WireEvent } from "../../protocol";
import { promptFor } from "../../protocol/handoff";
import { appendReplyText, completedText, type ReplyText } from "../../protocol/transcript";

export type Outcome = "completed" | "failed" | "stopped";
export type Ending = { outcome: Outcome; text: string; error?: string };
/** A task one thread handed to another. It lives as long as the app runs. */
export type Delegate = {
  thread: string;
  parent: string;
  title: string;
  started: number;
  /** Absent while it works. */
  ending?: Ending;
  done: Promise<Ending>;
  /** The parent has seen the ending. */
  collected?: boolean;
};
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
  rootOf: (thread: Thread) => string | undefined;
};

/** Turns that agents started and that still run. One agent in a loop must not start hundreds. */
export const maxAgentRuns = 8;
const maxResult = 20000;
const clip = (text: string) =>
  text.length > maxResult ? text.slice(0, maxResult) + "\n… The rest was cut off." : text;

/** Follows a turn's stream to its end and returns the answer in it. */
export async function readEnding(response: Response): Promise<Ending> {
  let answer: ReplyText = {
    text: "",
    answerStepIndex: undefined,
    workMessages: undefined,
    answerWorkIndex: undefined,
  };
  const steps = new Set<string>();
  let last: WireEvent | undefined;
  let rest = "";
  const decoder = new TextDecoder();
  for await (const chunk of response.body!) {
    const lines = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines.filter(Boolean)) {
      last = JSON.parse(line) as WireEvent;
      if (last.type === "tool") steps.add(last.value.id);
      if (last.type === "text") answer = appendReplyText(answer, last, steps.size);
    }
  }
  if (last?.type === "end")
    return { outcome: "completed", text: completedText({ role: "assistant", ...answer }) };
  const failed = last?.type === "error" ? last : undefined;
  return {
    outcome: failed?.stoppedByUser ? "stopped" : "failed",
    text: answer.text,
    error: failed?.value || "The agent stopped.",
  };
}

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
  const dropSeed = db.query("DELETE FROM agentThreads WHERE thread=?");

  let version = 0;
  let closed = false;
  const waiters = new Set<() => void>();
  // The workbench needs a turn until its saved state holds the turn's end.
  let turns: AgentTurn[] = [];
  /** The turns agents started that still run, and whether each is a delegated task. */
  const working = new Map<string, boolean>();
  const delegates = new Map<string, Delegate>();
  const outcomes = new Map<string, Outcome>();
  function changed() {
    version++;
    for (const wake of waiters) wake();
    waiters.clear();
    return version;
  }

  /**
   * Starts a turn with `prompt` and returns once it runs. A `created` thread is saved with it. A
   * `task` is a turn whose result goes to another agent. A `wake` is one the agent of the thread
   * already began, so it counts to no limit.
   */
  async function start(
    thread: Thread,
    prompt: string,
    from: string,
    { created = false, task = false, wake = false } = {},
  ) {
    if (closed) throw Error("Workspace closed");
    if (working.size >= maxAgentRuns && !wake)
      throw Error(
        `Agents already started ${maxAgentRuns} runs that still work. Wait for one to finish.`,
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
      access,
      fresh,
      sessionId,
      resumeSessionAt: sessionId ? thread.resumeSessionAt : undefined,
      folders,
      prompt: promptFor(thread, prompt),
      userText: prompt,
      prepareWorkspace: !thread.messages.length && !sessionId,
    };
    if (!wake) working.set(turnId, task);
    let response;
    try {
      response = await deps.run(
        job,
        () => {
          if (created) saveSeed.run(id, project, JSON.stringify(thread));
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
      access,
      userText: prompt,
      started,
      from,
    });
    changed();
    const ended = readEnding(response)
      .catch((error): Ending => ({ outcome: "failed", text: "", error: String(error) }))
      .finally(() => working.delete(turnId));
    return { ended };
  }

  function follow(parent: string, thread: Thread, run: Promise<Ending>) {
    const delegate: Delegate = {
      thread: thread.id,
      parent,
      title: thread.title,
      started: Date.now(),
      done: run,
    };
    delegates.set(thread.id, delegate);
    void run.then((ending) => {
      delegate.ending = ending;
      if (!closed) void report(parent);
    });
    return delegate;
  }
  const of = (parent: string) => [...delegates.values()].filter((item) => item.parent === parent);

  /**
   * Starts a turn in `parent` with the results it has not seen, once all its tasks are done. A
   * parent that still works asks for them itself, and one the user stopped is left alone.
   */
  async function report(parent: string) {
    const ready = () => {
      const waiting = of(parent).filter((item) => !item.collected);
      const idle = !closed && !deps.running(parent) && outcomes.get(parent) === "completed";
      return idle && waiting.length && waiting.every((item) => item.ending) ? waiting : [];
    };
    if (!ready().length) return;
    const thread = (await deps.threads()).find((item) => item.id === parent);
    const waiting = ready();
    // The user's own follow-up comes first. Its end brings this back here.
    if (!thread || thread.archivedAt || (thread.queue?.length && !thread.queueHeld) || !waiting.length)
      return;
    for (const item of waiting) item.collected = true;
    const results = waiting.map((item) => `## ${item.title}\n\n${describe(item.ending!)}`);
    const heading =
      waiting.length === 1 ? "The delegated task is done." : "The delegated tasks are done.";
    await start(thread, [heading, ...results].join("\n\n"), waiting[0].title).catch((error) => {
      for (const item of waiting) item.collected = false;
      console.error("Could not hand over the results of delegated tasks.", error);
    });
  }

  return {
    start,
    /** Starts `thread` as a task of `parent`. */
    async delegate(parent: string, thread: Thread, prompt: string, from: string, created = true) {
      const { ended } = await start(thread, prompt, from, { created, task: true });
      return follow(parent, thread, ended);
    },
    delegates: of,
    isTask: (turn: string) => working.get(turn) === true,
    /** Sends into the running turn. False when it takes no message now. */
    steer: (thread: string, text: string) => deps.steer(thread, { text, prompt: text }),
    stopDelegates(parent: string) {
      for (const item of of(parent)) {
        item.collected = true;
        if (!item.ending) deps.cancel(item.thread);
      }
    },
    /** Called when any turn ended, whoever started it. */
    ended(thread: string, outcome: Outcome) {
      outcomes.set(thread, outcome);
      if (!closed) void report(thread);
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
      for (const thread of threads) {
        if (thread.agent) dropSeed.run(thread.id);
        for (const message of turns.length ? thread.messages : [])
          if (message.turnId && isEnd(message)) ended.add(message.turnId);
      }
      if (ended.size) turns = turns.filter((turn) => !ended.has(turn.id));
    },
    forget(thread: string) {
      dropSeed.run(thread);
      turns = turns.filter((turn) => turn.thread !== thread);
      delegates.delete(thread);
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

/** What the agent that delegated a task reads about its end. */
export function describe({ outcome, text, error }: Ending) {
  if (outcome === "completed") return clip(text);
  const why = outcome === "stopped" ? "It was stopped before it was done." : "It failed: " + error;
  return [why, text && "Its last message:\n" + clip(text)].filter(Boolean).join("\n\n");
}
