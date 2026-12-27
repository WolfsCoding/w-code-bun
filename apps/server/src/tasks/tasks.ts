import { Effect, Fiber, Result } from "effect";
import { alarm, clockLayer, systemClock, type TaskClock } from "@w-code/tasks/clock";
import { taskError, taskIO, taskScope } from "./runtime";
import { providerNames, type Found } from "@w-code/agents/providers";
import type { Database } from "bun:sqlite";
import { resolveWorktree } from "@w-code/workspace/worktrees";
import { statSync } from "node:fs";
import type { ActiveTurn, Job, Project, Thread, WireEvent } from "@w-code/contracts";
import { promptFor } from "@w-code/contracts/handoff";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import {
  parseTask,
  tasksUnavailable,
  type TaskList,
  type TaskRun,
  type TaskSettings,
  type WebhookOutcome,
} from "@w-code/tasks";
import {
  due,
  graceMs,
  nextRun,
  onOpened,
  parseSchedule,
  sameSchedule,
  wallClock,
  type OpenedSchedule,
} from "@w-code/tasks/schedule";
import {
  retainedRequest,
  failedFilter,
  fillPrompt,
  maxFilledPrompt,
  type Filling,
  type WebhookRequest,
} from "@w-code/tasks/template";
import type { McpSecrets } from "../mcp/mcp";
import { openedItems, type Source } from "./opened";
import type { RunPlace } from "./runPlace";
import { script } from "./scripts";
import { taskSteps } from "./taskSteps";
import { webhookLog } from "./webhookLog";
import { workflowFiles } from "./workflowFiles";
import { stepOf, workflowRuns, type StepEnd } from "./workflows";
import { maxWebhookBody, webhooks, type Answer } from "./webhooks";

export { systemClock, type TaskClock } from "@w-code/tasks/clock";
type Ending = Extract<WireEvent, { type: "error" | "end" }> & { result?: string };
type Deps = {
  workflowFolder?: string;
  workflows?: { workflowsEnabled: boolean; workflowSkippedRunsKept: number };
  /** Names a custom frontend. Only the built-in workbench schedules tasks. */
  frontend?: string;
  clock?: TaskClock;
  projects: () => Project[];
  providers: () => Promise<Found>;
  /**
   * Starts a turn as the workbench does. `claim` runs in the transaction that records the
   * turn, so a run and its turn are saved together or not at all.
   */
  start: (job: Job, claim: () => void) => Promise<{ done: Promise<Ending> }>;
  /** A saved thread of an open project, brought up to date with its turns, and its folder. */
  thread: (id: string) => Promise<{ thread: Thread; workspace: string } | undefined>;
  /** Whether a turn runs in this thread. */
  busy: (thread: string) => boolean;
  steer?: (thread: string, prompt: string) => Promise<boolean>;
  /** Stops the turn that runs in this thread. */
  stop: (thread: string) => void;
  /** Whether a turn in this thread that a restart cut short can go on by itself. */
  goesOn: (thread: Thread) => boolean;
  /** Where the signing secrets of webhooks are kept. */
  secrets: McpSecrets;
  /** Where the issues or pull requests of a project are. */
  source: (project: Project, kind: OpenedSchedule["kind"]) => Promise<Source>;
  /** Makes a worktree for a run of `task` and sets it up. `day` goes into the name of its branch. */
  place: (
    project: Project,
    options: { base?: string; fromRemote?: boolean; task: string; day: string },
    signal: AbortSignal,
  ) => Promise<RunPlace>;
};
type Task = TaskSettings & { id: string; cursor: number };
type TaskRow = { id: string; data: string; cursor: number };
type RunRow = {
  id: number;
  slot: number | null;
  started: number;
  outcome: TaskRun["outcome"];
  reason: string | null;
  thread: string | null;
  hook: number | null;
  about: string | null;
};
/** The run a schedule asked for and the cursor that settles it. */
type Slot = { slot: number; cursor: number };
/** What started a run: its schedule, or a request to its webhook. The user otherwise. */
type Cause = Slot | { request: WebhookRequest };
/** A recorded run that has not started, because its thread was working or had follow-ups queued. */
type Waiting = { task: string; cause?: Cause };
/** Where a run starts its turn: in the thread its task continues, or a new one. */
type Target = { project: Project; workspace: string; thread?: Thread; worktree?: string };

// The longest the timer sleeps, so a changed system clock or time zone is noticed.
const HEARTBEAT = 30000;
const KEPT_RUNS = 30;
const SHOWN_RUNS = 8;
const HOUR = 3600000;
const MAX_WAITING = 5;
const MAX_RESULT = 20000;
const GATE_LIMIT = 60000;
const MAX_ABOUT = 200;

const unstarted = "Stopped before it started.";
const lapsed = "The task was off or paused when this run could start.";
const gateClosed = "The gate script did not let it start.";

const slotOf = (cause?: Cause) => (cause && "slot" in cause ? cause : undefined);
function stepEnd(event: Ending): StepEnd {
  if (event.type === "end") return { outcome: "completed", reason: null, result: event.result ?? "" };
  if (event.stoppedByUser) return { outcome: "stopped", reason: null, result: "" };
  return { outcome: "failed", reason: event.value || "The agent stopped.", result: "" };
}

/** The last event of a turn's stream, with the agent's last message as its result. */
export async function lastEvent(response: Response): Promise<Ending> {
  let last = "";
  let rest = "";
  let result = "";
  const text = new TextDecoder();
  for await (const chunk of response.body!) {
    const lines = (rest + text.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    for (const line of lines) {
      if (line) last = line;
      if (!line.includes('"type":"text"')) continue;
      const event: WireEvent = JSON.parse(line);
      if (event.type === "text") result = (event.startsMessage ? "" : result) + event.value;
    }
  }
  result = result.trim();
  if (result.length > MAX_RESULT)
    result = result.slice(0, MAX_RESULT) + "\n\n[Shortened. The thread has the whole message.]";
  return { ...JSON.parse(last), result };
}

const refuse = async (): Promise<never> => {
  throw Error(tasksUnavailable);
};
const alreadyClosed = Promise.resolve();
const unavailable = {
  methods: {
    tasks: refuse,
    saveTask: refuse,
    removeTask: refuse,
    runTask: refuse,
    stopTask: refuse,
    stopRun: refuse,
    pauseRun: refuse,
    resumeRun: refuse,
    answerRun: refuse,
    stepResult: refuse,
    pauseTasks: refuse,
    taskWebhook: refuse,
    webhookDeliveries: refuse,
    webhookDelivery: refuse,
  },
  webhook: async (_: Request) => new Response(null, { status: 404 }),
  until: refuse,
  unsaved: (): Thread[] => [],
  continued: (): ActiveTurn[] => [],
  holds: (_: string) => false,
  delivered() {},
  configureWorkflows(_settings: NonNullable<Deps["workflows"]>) {},
  resume() {},
  forget() {},
  close: () => alreadyClosed,
};

/**
 * The scheduled tasks of a profile and the one timer that runs them. Tasks only come from
 * `saveTask`. A run starts a turn in a new thread, which the workbench picks up from `unsaved`,
 * or in the thread its task continues, which it picks up from `continued`.
 */
export function scheduledTasks(db: Database, deps: Deps) {
  if (deps.frontend !== undefined) return unavailable;
  const clock = deps.clock ?? systemClock;
  const time = clockLayer(clock);
  const jobs = taskScope();
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduledTasks(
      id TEXT PRIMARY KEY, data TEXT NOT NULL, cursor INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS scheduledRuns(
      id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, slot INTEGER,
      started INTEGER NOT NULL, outcome TEXT NOT NULL, reason TEXT, thread TEXT,
      UNIQUE(task,slot));
    CREATE TABLE IF NOT EXISTS scheduledThreads(
      thread TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS webhookWindows(
      run INTEGER PRIMARY KEY, task TEXT NOT NULL, key TEXT NOT NULL, due INTEGER NOT NULL, payload TEXT NOT NULL);
    CREATE TRIGGER IF NOT EXISTS closeWebhookWindow AFTER UPDATE OF outcome ON scheduledRuns
      WHEN OLD.outcome='waiting' AND NEW.outcome<>'waiting'
      BEGIN
        DELETE FROM webhookWindows WHERE run=NEW.id;
      END;
    CREATE TABLE IF NOT EXISTS scheduledPause(
      id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL);
  `);
  for (const [name, type] of [
    ["hook", "INTEGER"],
    ["about", "TEXT"],
  ])
    if (!db.query("SELECT 1 FROM pragma_table_info('scheduledRuns') WHERE name=?").get(name))
      db.exec(`ALTER TABLE scheduledRuns ADD COLUMN ${name} ${type}`);
  const steps = taskSteps(db);
  let enabled = deps.workflows?.workflowsEnabled ?? true;
  let kept = deps.workflows?.workflowSkippedRunsKept ?? 500;
  const blocked = (task: TaskSettings) => !enabled && task.steps !== undefined;
  const flows = workflowRuns(db, {
    enabled: () => enabled,
    jobs,
    now: clock.now,
    steps,
    start: (flow, step, prompt, claim) =>
      Effect.gen(function* () {
        const target = yield* destination(flow.task, step, flow.worktree);
        if (typeof target === "string") return yield* Effect.fail(taskError("destination", target));
        return yield* launch(flow.task, step, prompt, target, ({ id }) => claim(id), flow.request);
      }),
    goOn: ({ task }, step, id) =>
      Effect.gen(function* () {
        const found = yield* taskIO("thread", () => deps.thread(id));
        const project = deps.projects().find((item) => item.id === found?.thread.project);
        if (!found || !project || !deps.goesOn(found.thread)) return;
        return yield* launch(task, step, CONTINUE_PROMPT, { project, ...found }, () => {});
      }),
    stop: deps.stop,
    settle: finish,
    changed,
  });
  const opened = openedItems(db, {
    now: clock.now,
    async source(id, kind) {
      const project = deps.projects().find((item) => item.id === id);
      if (!project || project.archived) throw Error("The project is not in the list.");
      return deps.source(project, kind);
    },
    task(id) {
      const task = paused() ? undefined : read(id);
      return task?.enabled && !blocked(task) ? lookingFor(task) : undefined;
    },
    room: ({ id, schedule }) =>
      hookRuns.get(id, clock.now() - HOUR)!.runs < schedule.perHour &&
      waitingRuns.get(id)!.runs < MAX_WAITING,
    start: enqueue,
    changed,
    arm,
  });
  // A run the last session left running ended with that session. Workflows go on instead.
  const interrupted = "W Code closed during this run.";
  for (const [table, id] of [
    ["scheduledRuns", "id"],
    ["scheduledSteps", "run"],
  ])
    db.run(
      `UPDATE ${table} SET outcome='interrupted',reason=? WHERE outcome='running'
        AND ${id} NOT IN (SELECT run FROM workflowRuns)`,
      [interrupted],
    );
  db.run(
    "UPDATE scheduledRuns SET outcome='skipped',reason=? WHERE outcome='waiting' AND id NOT IN (SELECT run FROM webhookWindows)",
    ["W Code closed before this run started."],
  );
  const rows = db.query<TaskRow, []>("SELECT id,data,cursor FROM scheduledTasks ORDER BY rowid");
  const row = db.query<TaskRow, [string]>("SELECT id,data,cursor FROM scheduledTasks WHERE id=?");
  const saveRow = db.query(
    "INSERT INTO scheduledTasks VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=?2,cursor=?3",
  );
  const dropRow = db.query("DELETE FROM scheduledTasks WHERE id=?");
  const dropRuns = db.query("DELETE FROM scheduledRuns WHERE task=?");
  const moveCursor = db.query("UPDATE scheduledTasks SET cursor=? WHERE id=?");
  const addRun = db.query(
    `INSERT INTO scheduledRuns(task,slot,started,outcome,reason,thread,hook,about)
      VALUES(?,?,?,?,?,?,?,?)`,
  );
  // Runs of the last hour stay, as a webhook's limit counts them.
  const trimRuns = db.query(
    `DELETE FROM scheduledRuns WHERE task=?1 AND outcome NOT IN ('running','waiting')
      AND (hook IS NULL OR outcome='skipped' OR started<?2) AND id NOT IN
      (SELECT id FROM scheduledRuns WHERE task=?1 ORDER BY id DESC LIMIT ${KEPT_RUNS})`,
  );
  const trimSkipped = db.query(
    `DELETE FROM scheduledRuns WHERE task=?1 AND outcome='skipped' AND id NOT IN
      (SELECT id FROM scheduledRuns WHERE task=?1 AND outcome='skipped' ORDER BY id DESC LIMIT ?2)`,
  );
  function trimHistory(id: string) {
    if (read(id)?.steps !== undefined) trimSkipped.run(id, kept);
    else trimRuns.run(id, clock.now() - HOUR);
  }
  const hookRuns = db.query<{ runs: number; first: number | null }, [string, number]>(
    `SELECT count(*) AS runs,min(started) AS first FROM scheduledRuns
      WHERE task=? AND hook=1 AND outcome<>'skipped' AND started>?`,
  );
  const waitingRuns = db.query<{ runs: number }, [string]>(
    "SELECT count(*) AS runs FROM scheduledRuns WHERE task=? AND outcome='waiting'",
  );
  const repeatSkip = db.query(
    `UPDATE scheduledRuns SET started=?1 WHERE id=(SELECT max(id) FROM scheduledRuns WHERE task=?2)
      AND outcome='skipped' AND hook=1 AND reason=?3`,
  );
  // A gate can turn down every slot for days, which would push the real runs off the list.
  const repeatGate = db.query(
    `UPDATE scheduledRuns SET started=?1,slot=?4 WHERE id=(SELECT max(id) FROM scheduledRuns WHERE task=?2)
      AND outcome='skipped' AND slot IS NOT NULL AND reason=?3`,
  );
  const setRun = db.query(
    "UPDATE scheduledRuns SET started=?,outcome=?,reason=?,thread=? WHERE id=? AND outcome='waiting'",
  );
  const endRun = db.query(
    "UPDATE scheduledRuns SET outcome=?,reason=? WHERE id=? AND outcome IN ('running','paused')",
  );
  const runsOf = db.query<RunRow, [string]>(
    `SELECT id,slot,started,outcome,reason,thread,hook,about FROM scheduledRuns
      WHERE task=? ORDER BY id DESC LIMIT ${SHOWN_RUNS}`,
  );
  /** The run a task has going, then the ones that wait. */
  const open = db.query<Pick<RunRow, "id" | "outcome" | "thread">, [string]>(
    `SELECT id,outcome,thread FROM scheduledRuns WHERE task=? AND outcome IN ('running','waiting')
      ORDER BY outcome,id`,
  );
  const working = (task: string) => open.get(task)?.outcome === "running";
  const taken = db.query("SELECT 1 FROM scheduledRuns WHERE task=? AND slot=?");
  const seeds = db.query<{ project: string; data: string }, []>(
    "SELECT project,data FROM scheduledThreads ORDER BY rowid",
  );
  const saveSeed = db.query("INSERT INTO scheduledThreads VALUES(?,?,?)");
  const dropSeed = db.query("DELETE FROM scheduledThreads WHERE thread=?");
  const pauseRow = db.query<{ paused: number }, []>("SELECT paused FROM scheduledPause");
  const paused = () => !!pauseRow.get()?.paused;

  function decode({ id, data, cursor }: TaskRow): Task {
    const task: TaskSettings = JSON.parse(data);
    return { ...task, schedule: parseSchedule(task.schedule) ?? task.schedule, id, cursor };
  }
  const all = () => rows.all().map(decode);
  function read(id: unknown) {
    const found = typeof id === "string" ? row.get(id) : null;
    return found ? decode(found) : undefined;
  }
  const lookingFor = ({ schedule, ...task }: Task) =>
    onOpened(schedule) ? { ...task, schedule } : undefined;
  /** Records a run, or moves on the one that waited as `run`, and settles its slot. */
  const record = db.transaction(
    (
      task: string,
      cause: Cause | undefined,
      run: number | undefined,
      outcome: TaskRun["outcome"],
      reason: string | null,
      thread: string | null = null,
    ) => {
      const now = clock.now();
      if (run !== undefined) {
        setRun.run(now, outcome, reason, thread, run);
        if (outcome === "skipped") trimHistory(task);
        return run;
      }
      const at = slotOf(cause);
      if (at) moveCursor.run(at.cursor, task);
      const hook = cause && !at ? 1 : null;
      const item = cause && "request" in cause ? cause.request.about : undefined;
      const about = item ? `${item.name} ${item.title}`.slice(0, MAX_ABOUT) : null;
      const added = addRun.run(task, at?.slot ?? null, now, outcome, reason, thread, hook, about);
      trimHistory(task);
      steps.prune();
      flows.prune();
      return Number(added.lastInsertRowid);
    },
  );
  const log = webhookLog(db, clock.now);
  // A window owns one waiting run. Its deadline is fixed by the first delivery.
  const windows = db.query<{ run: number; task: string; due: number; payload: string }, [number]>(
    "SELECT run,task,due,payload FROM webhookWindows WHERE due>0 AND due<=? ORDER BY run",
  );
  db.run("UPDATE webhookWindows SET due=1 WHERE due=0");
  const deadline = db.query<{ due: number | null }, []>(
    "SELECT min(due) AS due FROM webhookWindows WHERE due>0",
  );
  const pending = db.query<{ run: number }, [string, string, number]>(
    "SELECT run FROM webhookWindows WHERE task=? AND key=? AND due>?",
  );
  const remove = db.transaction((task: string) => {
    db.run("DELETE FROM webhookWindows WHERE task=?", [task]);
    for (const [run, item] of waiting) if (item.task === task) waiting.delete(run);
    dropRow.run(task);
    dropRuns.run(task);
    log.forget(task);
    opened.forget(task);
    steps.prune();
    flows.prune();
  });
  function skip(task: Task, cause: Cause | undefined, reason: string, run?: number) {
    const at = slotOf(cause);
    if (run !== undefined && reason === lapsed) opened.free(run);
    if (run === undefined && at && taken.get(task.id, at.slot)) moveCursor.run(at.cursor, task.id);
    else if (
      at &&
      reason === gateClosed &&
      repeatGate.run(clock.now(), task.id, reason, at.slot).changes
    )
      moveCursor.run(at.cursor, task.id);
    else record(task.id, cause, run, "skipped", reason);
  }
  const signatureOf = ({ schedule }: TaskSettings) =>
    schedule.kind === "webhook" ? schedule.signature : undefined;
  const hooks = webhooks(
    db,
    clock.now,
    deps.secrets,
    (id) => {
      const task = read(id);
      return task && signatureOf(task);
    },
    deliver,
    jobs,
  );
  const syncHooks = () =>
    hooks.sync(all().flatMap((task) => (task.schedule.kind === "webhook" ? [task.id] : [])));

  let closed = false;
  let shutdown: Promise<void> | undefined;
  function requireOpen() {
    if (closed) throw Error("The scheduler is closed.");
  }
  let version = 0;
  let cancel: (() => void) | undefined;
  const waiters = new Set<() => void>();
  const firing = new Set<string>();
  const waiting = new Map<number, Waiting>();
  // Runs the user stopped that have not ended yet.
  const stopped = new Set<number>();
  // Runs whose worktree is being made, and the worktrees of those that work.
  const preparing = new Map<number, AbortController>();
  const places = new Map<number, RunPlace>();
  const closing = new AbortController();
  // Turns that runs started in threads the workbench holds, until a saved state shows them.
  const continued = new Map<string, ActiveTurn>();
  function arm() {
    cancel?.();
    cancel = undefined;
    if (closed) return;
    const zone = clock.zone();
    // The pause holds back new runs, not the steps of those that have started.
    const times = enabled ? flows.next() : [];
    const nextWindow = deadline.get()?.due;
    if (nextWindow != null) times.push(nextWindow);
    for (const task of paused() ? [] : all()) {
      if (!task.enabled || blocked(task) || firing.has(task.id)) continue;
      const next = onOpened(task.schedule)
        ? opened.next(task.id)
        : nextRun(task.schedule, task.cursor, zone);
      if (next !== null) times.push(next);
    }
    if (times.length) wakeAt(Math.min(...times));
  }
  function wakeAt(deadline: number) {
    const timer = jobs.fork(
      alarm(deadline, HEARTBEAT).pipe(Effect.provide(time), Effect.andThen(Effect.sync(tick))),
    );
    cancel = () => void Effect.runFork(Fiber.interrupt(timer));
  }
  function changed() {
    version++;
    for (const wake of waiters) wake();
    waiters.clear();
    arm();
  }
  /** Why a task, or a step of one, cannot run now, or where it runs. Its run can have a worktree. */
  const destination = Effect.fn("tasks.destination")(function* (
    task: TaskSettings,
    step = 1,
    worktree?: string,
  ) {
    const found = task.thread ? yield* taskIO("thread", () => deps.thread(task.thread!)) : undefined;
    // A thread can be in another project by now. Its run follows it there.
    const id = found?.thread.project ?? task.project;
    const project = deps.projects().find((item) => item.id === id);
    if (!project) return "The project is no longer in the list.";
    if (project.archived) return "The project is archived.";
    if (task.thread && !found) return "The thread no longer exists.";
    if (found?.thread.archivedAt) return "The thread is archived.";
    if (found?.thread.access === "full-access" && task.access !== "full-access")
      return "The thread was switched to Full access. Save the task again to allow that.";
    if (!found && !worktree && task.start?.kind === "existing") {
      const { path } = task.start;
      const verified = yield* Effect.result(
        taskIO("checkout", () => resolveWorktree(project.root, { kind: "open", path })),
      );
      if (Result.isFailure(verified)) return verified.failure.message;
      if (verified.success !== project.root) worktree = verified.success;
    }
    const workspace = worktree ?? found?.workspace ?? project.root;
    try {
      if (!statSync(workspace).isDirectory()) throw Error();
    } catch {
      return worktree || found?.thread.worktree
        ? "The worktree is missing."
        : "The project folder is missing.";
    }
    const { provider, account } = found?.thread ?? stepOf(task, step);
    // A turn of an added account looks for its CLI itself.
    if (!account && !(yield* taskIO("providers", deps.providers))[provider])
      return providerNames[provider] + " is not installed.";
    return { project, workspace, thread: found?.thread, worktree };
  });
  /** Why the gate script of a task keeps a run from starting, if it does. */
  const refusedByGate = (gate: string, cwd: string) =>
    script(gate, { cwd, timeout: GATE_LIMIT, signal: closing.signal }).pipe(
      Effect.match({
        onFailure: () => "The gate script could not run.",
        onSuccess: (code) =>
          code === "late"
            ? "The gate script took longer than a minute."
            : code === 0
              ? undefined
              : gateClosed,
      }),
    );
  /** What a run sends into a new thread, or into the one its task continues. */
  function turn(
    task: TaskSettings,
    step: number,
    prompt: string,
    { project, workspace, thread: bound, worktree }: Target,
    about: WebhookRequest["about"],
  ) {
    const now = clock.now();
    const part = stepOf(task, step);
    const thread: Thread = bound ?? {
      id: crypto.randomUUID(),
      project: project.id,
      ...(worktree && { worktree }),
      title: [task.name, about?.name, task.steps && "Step " + step].filter(Boolean).join(" · "),
      provider: part.provider,
      account: part.account,
      model: part.model,
      effort: part.effort,
      speed: part.speed,
      ultracode: part.ultracode,
      access: part.access,
      scheduled: task.name,
      ...("id" in task && typeof task.id === "string" && !task.steps && { scheduledTaskId: task.id }),
      messages: [],
      tabs: [],
      active: "",
      pinned: false,
      settled: false,
      unread: true,
      updated: now,
      createdAt: now,
      draft: "",
    };
    const { id, provider, account, model, access } = thread;
    const turnId = crypto.randomUUID();
    const fresh = thread.fresh || (task.fresh && !!thread.messages.length) || undefined;
    const sessionId = fresh ? undefined : thread.sessionId;
    const job: Job = {
      ...{ id, workspace, turnId, provider, account, model, access },
      prompt: promptFor({ ...thread, fresh, sessionId }, prompt),
      userText: prompt,
      ...(bound
        ? {
            project: thread.project,
            effort: thread.effort,
            agentOptions: thread.agentOptions,
            speed: thread.speed,
            ultracode: thread.ultracode,
            fresh,
            sessionId,
            forkSession: sessionId ? thread.forkSession : undefined,
            resumeSessionAt: sessionId && thread.resumeSessionAt,
            folders: thread.folders,
          }
        : {
            prepareWorkspace: true,
            effort: thread.effort,
            speed: thread.speed,
            ultracode: thread.ultracode,
          }),
    };
    const active: ActiveTurn = {
      ...{ id: turnId, thread: id, workspace, provider, account, access },
      userText: prompt,
      started: now,
      ...(fresh && { fresh }),
    };
    return { thread, job, active };
  }
  function finish(run: number, outcome: TaskRun["outcome"], reason: string | null) {
    stopped.delete(run);
    const place = places.get(run);
    if (place) jobs.fork(Effect.uninterruptible(Effect.promise(async () => place.release())));
    places.delete(run);
    endRun.run(outcome, reason, run);
    changed();
    pump();
  }
  /** Starts a turn of a task or step. `claim` records its run in the transaction of the turn. */
  const launch = Effect.fn("tasks.launch")(function* (
    task: TaskSettings,
    step: number,
    prompt: string,
    target: Target,
    claim: (thread: Thread) => void,
    request?: WebhookRequest,
  ) {
    if (closed) return yield* Effect.fail(taskError("start", "W Code closed during this run."));
    if (prompt.length > maxFilledPrompt)
      return yield* Effect.fail(
        taskError("prompt", "Its prompt is longer than 100,000 characters with the results before it."),
      );
    const bound = target.thread;
    const { thread, job, active } = turn(task, step, prompt, target, request?.about);
    const { done } = yield* taskIO("start", () =>
      deps.start(job, () => {
        if (closed) throw Error("W Code closed during this run.");
        claim(thread);
        if (!bound) saveSeed.run(thread.id, thread.project, JSON.stringify(thread));
      }),
    );
    if (bound) continued.set(active.id, active);
    const failed = (error: unknown): StepEnd => stepEnd({ type: "error", value: String(error) });
    return { thread: thread.id, done: Effect.promise(() => done.then(stepEnd, failed)) };
  });
  /** Why a new run of a task has to wait for another one. `waited` is a run that has waited. */
  function held(task: string, waited?: number) {
    if (working(task)) return "The previous run was still working.";
    if (waited === undefined && open.get(task)) return "The previous run was still waiting.";
  }
  function fire(task: Task, cause?: Cause, waited?: number) {
    let waits = false;
    let place: RunPlace | undefined;
    return Effect.gen(function* () {
      const at = slotOf(cause);
      firing.add(task.id);
      let target = held(task.id, waited) ?? (yield* destination(task));
      if (at && waited === undefined && task.gate && typeof target !== "string")
        target = (yield* refusedByGate(task.gate, target.workspace)) ?? target;
      if (closed) return;
      const current = read(task.id);
      // The task can be removed, switched off, paused or saved again while the checks ran.
      if (!current) return;
      const off = cause && (!current.enabled || paused());
      if (waited === undefined) {
        if (off || (at && current.cursor !== task.cursor)) return;
        if (at && taken.get(task.id, at.slot)) return void moveCursor.run(at.cursor, task.id);
      } else if (off) {
        return skip(task, cause, lapsed, waited);
      } else if (stopped.delete(waited)) return skip(task, cause, unstarted, waited);
      if (typeof target === "string") return skip(task, cause, target, waited);
      const bound = target.thread;
      // Follow-ups the user queued go first, as they were there first.
      const wait = () => {
        waits = true;
        const reason = "The thread is busy. This run starts when it is free.";
        const run = waited ?? record(task.id, cause, undefined, "waiting", reason);
        waiting.set(run, { task: task.id, cause });
      };
      if (blocked(task)) return wait();
      if (bound && task.sendMode === "auto" && !task.fresh && deps.steer && deps.busy(bound.id)) {
        const request = cause && "request" in cause ? cause.request : undefined;
        const prompt = fillPrompt(task.prompt, { request }, request?.frameId);
        const steered = yield* taskIO("steer", () => deps.steer!(bound.id, prompt)).pipe(
          Effect.orElseSucceed(() => false),
        );
        if (closed || !read(task.id)) return;
        if (steered) {
          const run = record(task.id, cause, waited, "completed", null, bound.id);
          if (request?.frameId) log.sent(run, prompt);
          return;
        }
      }
      if (bound && (deps.busy(bound.id) || bound.queue?.length)) return wait();
      if (task.start?.kind === "worktree" && !bound) {
        // The slot is settled before the worktree is made, so a restart does not make another.
        const run = (waited ??= record(
          task.id,
          cause,
          undefined,
          "waiting",
          "Its worktree is being prepared.",
        ));
        const stop = new AbortController();
        preparing.set(run, stop);
        changed();
        const { year, month, day } = wallClock(clock.now(), clock.zone());
        const date = [year, month, day].map((part) => String(part).padStart(2, "0")).join("-");
        const { base, fromRemote } = task.start;
        const { project } = target;
        // The host may finish creating a worktree after shutdown was requested. Wait for
        // ownership before interrupting so the finalizer can still discard it.
        const prepared = yield* taskIO("worktree", () =>
          deps.place(project, { base, fromRemote, task: task.name, day: date }, stop.signal),
        ).pipe(
          Effect.tap((made) =>
            Effect.sync(() => {
              place = made;
            }),
          ),
          Effect.ensuring(Effect.sync(() => preparing.delete(run))),
          Effect.result,
          Effect.uninterruptible,
        );
        if (Result.isFailure(prepared)) {
          if (closed) return;
          return skip(task, cause, stop.signal.aborted ? unstarted : prepared.failure.message, run);
        }
        if (closed) return;
        const latest = read(task.id);
        if (!latest) return;
        if (stop.signal.aborted) return skip(task, cause, unstarted, run);
        if (cause && (!latest.enabled || paused())) return skip(task, cause, lapsed, run);
        target = { ...target, workspace: prepared.success.root, worktree: prepared.success.root };
      }
      const request = cause && "request" in cause ? cause.request : undefined;
      if (task.steps) {
        const run = db.transaction(() => {
          const run = record(task.id, cause, waited, "running", null);
          flows.create(run, { task, request, worktree: target.worktree });
          return run;
        })();
        if (place) places.set(run, place);
        place = undefined;
        return yield* flows.advance(run);
      }
      let run = 0;
      const prompt = fillPrompt(task.prompt, { request }, request?.frameId);
      const started = (thread: Thread) => {
        run = record(task.id, cause, waited, "running", null, thread.id);
        if (request?.frameId) log.sent(run, prompt);
        if (place) places.set(run, place);
        place = undefined;
        if (current.thread === null) {
          const { id, cursor, ...settings } = read(task.id)!;
          saveRow.run(id, JSON.stringify({ ...settings, thread: thread.id }), cursor);
        }
      };
      const launched = yield* Effect.result(launch(task, 1, prompt, target, started, request));
      if (Result.isFailure(launched)) {
        if (closed) return;
        // The user can send a message while the run was being checked.
        if (bound && deps.busy(bound.id)) return wait();
        return skip(task, cause, launched.failure.message, waited);
      }
      const { thread, done } = launched.success;
      if (stopped.has(run)) deps.stop(thread);
      jobs.fork(
        Effect.map(done, ({ outcome, reason }) => {
          // A closing host interrupts the turn. The next start records that.
          if (!closed) finish(run, outcome, reason);
        }),
      );
    }).pipe(
      Effect.ensuring(
        Effect.gen(function* () {
          firing.delete(task.id);
          if (place) yield* Effect.promise(() => place!.discard());
          if (!closed) {
            changed();
            if (!waits) pump();
          }
        }),
      ),
    );
  }
  /** Starts the runs that waited and can start now. `free` limits it to these threads. */
  function pump(free?: Set<string>) {
    if (closed) return;
    // A run that waits again moves to the end of the map. Deliveries start in the order they came.
    for (const [run, { task: id, cause }] of [...waiting].sort(([a], [b]) => a - b)) {
      const task = read(id);
      if (!task) waiting.delete(run);
      else if (blocked(task) || firing.has(id) || working(id)) continue;
      else if (
        task.thread &&
        ((deps.busy(task.thread) && task.sendMode !== "auto") || (free && !free.has(task.thread)))
      )
        continue;
      else {
        waiting.delete(run);
        jobs.fork(fire(task, cause, run));
      }
    }
  }
  /** Queues a run for a request. `keep` notes what the run is for in its transaction. */
  function enqueue(id: string, request: WebhookRequest, keep: (run: number) => void) {
    const cause = { request };
    const run = db.transaction(() => {
      const run = record(id, cause, undefined, "waiting", "It starts after the runs before it.");
      keep(run);
      return run;
    })();
    waiting.set(run, { task: id, cause });
    changed();
    pump();
  }
  /** Turns a request to a task's webhook into a run, one at a time and in order. */
  function deliver(id: string, request: WebhookRequest, received: number, unsigned?: string): Answer {
    const task = read(id);
    if (closed || task?.schedule.kind !== "webhook") return { status: 404, message: "Not found." };
    const {
      perHour,
      filters = [],
      duplicateKey,
      coalesceKey,
      coalesceWindowSeconds = 120,
      maxDeliveryAgeMinutes,
    } = task.schedule;
    request.frameId = crypto.randomUUID().slice(0, 8);
    const header = task.schedule.signature?.header;
    function ignore(outcome: WebhookOutcome, answer: Answer) {
      log.note(id, request, outcome, answer.message, header);
      changed();
      return answer;
    }
    if (unsigned) return ignore("unsigned", { status: 401, message: unsigned });
    if (blocked(task)) return ignore("off", { status: 409, message: "Workflows are off in Labs." });
    if (!task.enabled || paused())
      return ignore("off", { status: 409, message: "This task is off or scheduled tasks are paused." });
    if (maxDeliveryAgeMinutes && clock.now() - received > maxDeliveryAgeMinutes * 60000)
      return ignore("expired", { status: 200, message: "Ignored. The request is too old." });
    const failed = failedFilter(filters, request);
    if (failed) {
      const message = `Ignored. Filter ${failed} (${filters[failed - 1].path}) did not match.`;
      return ignore("filtered", { status: 200, message });
    }
    if (log.repeated(id, duplicateKey, request))
      return ignore("duplicate", {
        status: 200,
        message: "Ignored. A request with the same key already started a run.",
      });
    /** Notes in the runs why a request started nothing. Refusals for the same reason share a row. */
    const refuse = (status: number, message: string, retryAfter?: number) => {
      if (!repeatSkip.run(clock.now(), id, message).changes)
        record(id, { request }, undefined, "skipped", message);
      return ignore("refused", { status, message, retryAfter });
    };
    const key = log.hash(coalesceKey, request);
    const previous = key ? pending.get(id, key, clock.now()) : null;
    const { runs, first } = hookRuns.get(id, clock.now() - HOUR)!;
    if (!previous && runs >= perHour) {
      const limit = `The limit of ${perHour} ${perHour === 1 ? "run" : "runs"} an hour was reached.`;
      return refuse(429, limit, Math.ceil((first! + HOUR - clock.now()) / 1000));
    }
    if (!previous && waitingRuns.get(id)!.runs >= MAX_WAITING)
      return refuse(429, `${MAX_WAITING} runs were already waiting.`, 60);
    const prompt = fillPrompt(task.prompt, { request }, request?.frameId);
    if (prompt.length > maxFilledPrompt)
      return refuse(413, "The request makes the prompt longer than 100,000 characters.");
    if (!prompt.trim()) return refuse(422, "The request leaves the prompt empty.");
    if (key) {
      const templates = [
        task.prompt,
        ...(task.steps ?? []).map((step) => ("ask" in step ? step.ask : step.prompt)),
      ];
      const payload = JSON.stringify(retainedRequest(request, templates));
      if (payload.length > maxWebhookBody) return refuse(413, "The request is too large to coalesce.");
      const message = previous
        ? "Coalesced with an earlier request."
        : "Waiting for the coalesce window to close.";
      db.transaction(() => {
        const run = previous?.run ?? record(id, { request }, undefined, "waiting", message);
        if (previous) db.run("UPDATE webhookWindows SET payload=? WHERE run=?", [payload, run]);
        else
          db.run("INSERT INTO webhookWindows VALUES(?,?,?,?,?)", [
            run,
            id,
            key,
            clock.now() + coalesceWindowSeconds * 1000,
            payload,
          ]);
        log.remember(id, duplicateKey, request, run);
        log.note(id, request, previous ? "coalesced" : "pending", message, header, run, task.prompt);
      })();
      changed();
      return { status: 202, message };
    }
    const message = "Accepted.";
    enqueue(id, request, (run) => {
      log.remember(id, duplicateKey, request, run);
      log.note(id, request, "accepted", message, header, run, task.prompt);
    });
    return { status: 202, message };
  }
  function tick() {
    cancel = undefined;
    if (closed) return;
    try {
      lookForWork();
    } catch (error) {
      // Such as a full disk. Thrown from a timer, it would end the app with every agent.
      console.error("Could not look for scheduled tasks.", error);
      if (!cancel) wakeAt(clock.now() + HEARTBEAT);
    }
  }
  function cancelWindows(task?: string) {
    const runs = db
      .query<{ run: number; task: string }, [string | null]>(
        "SELECT run,task FROM webhookWindows WHERE (?1 IS NULL OR task=?1)",
      )
      .all(task ?? null);
    for (const { run, task } of runs) {
      if (
        !waiting.delete(run) &&
        !db.query("SELECT 1 FROM webhookWindows WHERE run=? AND due>0").get(run)
      )
        continue;
      setRun.run(clock.now(), "skipped", lapsed, null, run);
      trimHistory(task);
    }
  }
  function dispatchWindows() {
    let ready = false;
    for (const { run, task, payload } of windows.all(clock.now())) {
      if (waiting.has(run)) continue;
      ready = true;
      db.run("UPDATE webhookWindows SET due=0 WHERE run=?", [run]);
      const current = read(task);
      if (!current?.enabled || current.schedule.kind !== "webhook" || paused()) {
        setRun.run(clock.now(), "skipped", lapsed, null, run);
        trimHistory(task);
        continue;
      }
      waiting.set(run, { task, cause: { request: JSON.parse(payload) } });
    }
    if (ready) {
      changed();
      pump();
    }
  }
  function lookForWork() {
    dispatchWindows();
    if (enabled) flows.retry();
    let moved = false;
    if (!paused()) {
      const now = clock.now();
      const zone = clock.zone();
      for (const task of all()) {
        if (!task.enabled || blocked(task) || firing.has(task.id)) continue;
        const looks = lookingFor(task);
        if (looks) jobs.fork(opened.look(looks));
        // The clock was ahead when this was settled. Runs that are repeated by going back are `taken`.
        if (task.cursor - now > graceMs && task.schedule.kind !== "once") {
          moveCursor.run((task.cursor = now), task.id);
          moved = true;
        }
        const owed = due(task.schedule, task.cursor, now, zone);
        if (owed.kind === "run") jobs.fork(fire(task, owed));
        if (owed.kind !== "missed") continue;
        skip(task, owed, "W Code was closed or scheduled tasks were paused at that time.");
        moved = true;
      }
    }
    if (moved) changed();
    else arm();
  }
  function run({ id, slot, started, outcome, reason, thread, hook, about }: RunRow): TaskRun {
    const base = {
      id,
      started,
      ...(slot !== null && { slot }),
      ...(about ? { about } : hook && { webhook: true as const }),
    };
    if (outcome === "skipped" || outcome === "waiting")
      return { ...base, outcome, reason: reason ?? "" };
    const why = reason ? { reason } : {};
    const parts = flows.steps(id);
    const hold = flows.held(id);
    if (parts.length || hold !== undefined || outcome === "paused" || thread === null)
      return { ...base, outcome, steps: parts, ...why, ...(hold && { pausing: true as const }) };
    return { ...base, outcome, thread, ...why };
  }
  function list(): TaskList {
    const zone = clock.zone();
    return {
      paused: paused(),
      zone,
      tasks: all().map(({ cursor, ...task }) => ({
        ...task,
        next: task.enabled && !blocked(task) ? nextRun(task.schedule, cursor, zone) : null,
        ...(task.enabled && { problem: opened.problem(task.id) }),
        runs: runsOf.all(task.id).map(run),
      })),
    };
  }
  const saveTask = Effect.fn("tasks.save")(function* (
    input: unknown,
    id?: string | null,
    signingSecret?: unknown,
  ) {
    const settings = yield* Effect.try({
      try: () => parseTask(input),
      catch: (cause) => taskError("validate", cause),
    });
    if (blocked(settings))
      return yield* Effect.fail(taskError("validate", "Turn on Workflows in Labs first."));
    const previous = read(id);
    if (id != null && !previous)
      return yield* Effect.fail(taskError("validate", "This task no longer exists."));
    const project = deps.projects().find((item) => item.id === settings.project);
    if (!project) return yield* Effect.fail(taskError("validate", "Choose a project."));
    if (settings.start?.kind === "existing" && settings.enabled && !settings.thread) {
      const { path } = settings.start;
      settings.start.path = yield* taskIO("checkout", () =>
        resolveWorktree(project.root, { kind: "open", path }),
      );
    }
    // A thread that was fine when it was chosen is not checked again, so its task stays editable.
    if (settings.thread && settings.thread !== previous?.thread) {
      const found = yield* taskIO("thread", () => deps.thread(settings.thread!));
      if (!found) return yield* Effect.fail(taskError("validate", "That thread no longer exists."));
      if (found.thread.archivedAt)
        return yield* Effect.fail(
          taskError("validate", "That thread is archived. Unarchive it or pick another one."),
        );
      if (found.thread.project !== settings.project)
        return yield* Effect.fail(taskError("validate", "That thread belongs to a different project."));
    }
    const now = clock.now();
    const { schedule } = settings;
    // A new schedule, or a task switched back on, counts from now. Runs it passed stay passed.
    const restart =
      !previous ||
      !sameSchedule(previous.schedule, schedule) ||
      (onOpened(schedule) && previous.project !== settings.project) ||
      (settings.enabled && !previous.enabled);
    if (schedule.kind === "once" && restart && settings.enabled && schedule.at <= now)
      return yield* Effect.fail(
        taskError("validate", "The run time has passed. Pick a time in the future."),
      );
    const task = previous?.id ?? crypto.randomUUID();
    const newest =
      onOpened(schedule) && restart && settings.enabled
        ? yield* opened.newest(settings.project, schedule.kind)
        : undefined;
    const signature = signatureOf(settings);
    // The secret is in the credential store before the task that needs it is saved.
    const signing =
      signature && (signingSecret || !hooks.signs(task)) && (yield* hooks.keep(signingSecret));
    if (closed) return yield* Effect.fail(taskError("save", "The scheduler is closed."));
    saveRow.run(task, JSON.stringify(settings), restart ? now : previous.cursor);
    if (!settings.enabled || schedule.kind !== "webhook") cancelWindows(task);
    if (newest !== undefined) opened.mark(task, newest);
    syncHooks();
    if (signing || !signature) hooks.sign(task, signing || null);
    changed();
    return list();
  }, Effect.scoped);
  const refresh = deps.workflowFolder && workflowFiles(db, deps.workflowFolder, clock.now);
  function refreshFiles() {
    if (!closed && enabled && refresh && refresh()) {
      syncHooks();
      changed();
    }
  }
  let watch: ReturnType<typeof setInterval> | undefined;
  function watchFiles() {
    clearInterval(watch);
    if (!enabled || !refresh) return;
    refreshFiles();
    watch = setInterval(refreshFiles, 5000);
    watch.unref();
  }
  watchFiles();
  syncHooks();
  arm();
  // The rest of the host is not there yet.
  let recovered = false;
  function recover() {
    if (!closed && enabled && !recovered) {
      recovered = true;
      jobs.fork(flows.recover);
    }
  }
  queueMicrotask(recover);
  return {
    configureWorkflows(settings: NonNullable<Deps["workflows"]>) {
      enabled = settings.workflowsEnabled;
      kept = settings.workflowSkippedRunsKept;
      watchFiles();
      for (const task of all()) if (task.steps) trimSkipped.run(task.id, kept);
      if (enabled) {
        if (recovered) flows.retry();
        else recover();
        pump();
      }
      changed();
    },
    /** Answers a request to a webhook address, from the loopback listener or any other way in. */
    webhook: hooks.handle,
    methods: {
      async tasks() {
        refreshFiles();
        return list();
      },
      async saveTask(...args: Parameters<typeof saveTask>) {
        requireOpen();
        return jobs.run(saveTask(...args));
      },
      async taskWebhook(id: string, replace?: boolean) {
        return hooks.address(id, replace === true);
      },
      async webhookDeliveries(id: string) {
        return log.list(id);
      },
      async webhookDelivery(id: number) {
        return log.read(id);
      },
      async removeTask(id: string) {
        requireOpen();
        remove(id);
        syncHooks();
        changed();
        return list();
      },
      /** Runs a task once, now. Its schedule stays as it is. */
      async runTask(id: string) {
        requireOpen();
        const task = read(id);
        if (!task) throw Error("This task no longer exists.");
        if (blocked(task)) throw Error("Turn on Workflows in Labs first.");
        if (task.schedule.kind === "webhook")
          throw Error("This task runs when its webhook gets a request.");
        if (onOpened(task.schedule)) throw Error("This task runs when something new is opened.");
        if (firing.has(task.id)) throw Error("This task is already starting a run.");
        return jobs.run(Effect.map(fire(task), list));
      },
      /** Stops the run a task has going, with the steps that would follow, and drops those that wait. */
      async stopTask(id: string) {
        requireOpen();
        for (const { id: run, outcome, thread } of open.all(id)) {
          if (
            outcome === "waiting" &&
            (waiting.delete(run) ||
              db.query("SELECT 1 FROM webhookWindows WHERE run=? AND due>0").get(run))
          ) {
            setRun.run(clock.now(), "skipped", unstarted, null, run);
            trimHistory(id);
            continue;
          }
          const prepared = preparing.get(run);
          if (prepared) prepared.abort();
          else if (flows.held(run) !== undefined) flows.stop(run);
          else stopped.add(run);
          if (thread && stopped.has(run)) deps.stop(thread);
        }
        changed();
        return list();
      },
      /** Ends one run of a workflow, also a paused one. */
      async stopRun(run: number) {
        requireOpen();
        flows.stop(run);
        return list();
      },
      async pauseRun(run: number) {
        requireOpen();
        flows.pause(run);
        return list();
      },
      async resumeRun(run: number) {
        requireOpen();
        if (!enabled) throw Error("Turn on Workflows in Labs first.");
        await flows.resume(run);
        requireOpen();
        return list();
      },
      async answerRun(run: number, step: number, answer: unknown) {
        requireOpen();
        if (!enabled) throw Error("Turn on Workflows in Labs first.");
        await flows.answer(run, step, answer);
        requireOpen();
        return list();
      },
      async stepResult(run: number, step: number) {
        return steps.result(run, step);
      },
      async pauseTasks(pause: boolean) {
        requireOpen();
        if (typeof pause !== "boolean") throw Error("Invalid request");
        if (pause) cancelWindows();
        db.run("INSERT OR REPLACE INTO scheduledPause VALUES(1,?)", [Number(pause)]);
        changed();
        return list();
      },
    },
    /** Resolves with the current version once tasks or runs changed after version `seen`. */
    until(seen: number) {
      return new Promise<number>((resolve) => {
        const answer = () => resolve(version);
        if (closed || version > seen) answer();
        else waiters.add(answer);
      });
    },
    /** The threads runs created in these projects that no saved state holds yet. */
    unsaved(projects: Project[]): Thread[] {
      const ids = new Set(projects.map((project) => project.id));
      return seeds.all().flatMap((seed) => (ids.has(seed.project) ? [JSON.parse(seed.data)] : []));
    },
    /** The turns runs started in saved threads that no saved state shows yet. */
    continued: () => [...continued.values()],
    /** Whether a workflow goes on by itself with the turn a restart cut short in this thread. */
    holds: flows.holds,
    /** Called in the transaction that saves these threads. */
    delivered(threads: Thread[]) {
      for (const thread of threads) {
        if (thread.scheduled !== undefined) dropSeed.run(thread.id);
        for (const turn of continued.values())
          if (turn.thread === thread.id && thread.messages.some((m) => m.turnId === turn.id))
            continued.delete(turn.id);
      }
    },
    /** Called when these threads may have become free: a turn ended or a queue was emptied. */
    resume(threads: string[]) {
      if (!closed && waiting.size) pump(new Set(threads));
    },
    /** A deleted thread takes the tasks that continue it along, as in T3 Code. */
    forget(thread: string) {
      if (closed) return;
      dropSeed.run(thread);
      for (const turn of continued.values()) if (turn.thread === thread) continued.delete(turn.id);
      const bound = all().filter((task) => task.thread === thread);
      for (const task of bound) remove(task.id);
      if (!bound.length) return;
      syncHooks();
      changed();
    },
    close() {
      if (shutdown) return shutdown;
      // Abort listeners can call close again before the first call returns.
      const done = Promise.withResolvers<void>();
      shutdown = done.promise;
      closed = true;
      clearInterval(watch);
      flows.close();
      opened.close();
      const listener = hooks.close();
      closing.abort();
      for (const stop of preparing.values()) stop.abort();
      const releasing = [...places.values()].map(async (place) => place.release());
      cancel?.();
      for (const wake of waiters) wake();
      waiters.clear();
      void Promise.allSettled([jobs.close(), listener, ...releasing]).then((results) => {
        const failure = results.find((result) => result.status === "rejected");
        if (failure) done.reject(failure.reason);
        else done.resolve();
      });
      return shutdown;
    },
  };
}
