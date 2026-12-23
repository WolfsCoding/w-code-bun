import { providerNames } from "../agents/providers";
import type { Database } from "bun:sqlite";
import { statSync } from "node:fs";
import type { Job, Project, Thread, WireEvent } from "../protocol";
import { parseTask, tasksUnavailable, type TaskList, type TaskRun, type TaskSettings } from "../tasks";
import { due, nextRun, sameSchedule } from "../tasks/schedule";

export type TaskClock = {
  now: () => number;
  /** The time zone daily and weekly runs are counted in. */
  zone: () => string;
  /** Calls `run` once after `ms`. Returns what cancels it. */
  after: (ms: number, run: () => void) => () => void;
};
const systemClock: TaskClock = {
  now: Date.now,
  zone: () => Intl.DateTimeFormat().resolvedOptions().timeZone,
  after(ms, run) {
    const timer = setTimeout(run, ms);
    return () => clearTimeout(timer);
  },
};
type Ending = Extract<WireEvent, { type: "error" | "end" }>;
type Deps = {
  /** Names a custom frontend. Only the built-in workbench schedules tasks. */
  frontend?: string;
  clock?: TaskClock;
  projects: () => Project[];
  providers: () => Promise<Record<Thread["provider"], boolean>>;
  /**
   * Starts a turn as the workbench does. `claim` runs in the transaction that records the
   * turn, so a run and its turn are saved together or not at all.
   */
  start: (job: Job, claim: () => void) => Promise<{ done: Promise<Ending> }>;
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
};
/** The run a schedule asked for and the cursor that settles it. Absent for a run by hand. */
type Slot = { slot: number; cursor: number };

// The longest the timer sleeps, so a changed system clock or time zone is noticed.
const HEARTBEAT = 30000;
const KEPT_RUNS = 30;
const SHOWN_RUNS = 8;

/** The last event of a turn's stream. */
export async function lastEvent(response: Response): Promise<Ending> {
  let last = "";
  let rest = "";
  const text = new TextDecoder();
  for await (const chunk of response.body!) {
    const lines = (rest + text.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop()!;
    last = lines.findLast(Boolean) ?? last;
  }
  return JSON.parse(last);
}

const refuse = async (): Promise<never> => {
  throw Error(tasksUnavailable);
};
const unavailable = {
  methods: { tasks: refuse, saveTask: refuse, removeTask: refuse, runTask: refuse, pauseTasks: refuse },
  until: refuse,
  unsaved: (): Thread[] => [],
  delivered() {},
  forget() {},
  close() {},
};

/**
 * The scheduled tasks of a profile and the one timer that runs them. Tasks only come from
 * `saveTask`. A run starts a turn in a new thread, which the workbench picks up from `unsaved`.
 */
export function scheduledTasks(db: Database, deps: Deps) {
  if (deps.frontend !== undefined) return unavailable;
  const clock = deps.clock ?? systemClock;
  db.exec(`
    CREATE TABLE IF NOT EXISTS scheduledTasks(
      id TEXT PRIMARY KEY, data TEXT NOT NULL, cursor INTEGER NOT NULL);
    CREATE TABLE IF NOT EXISTS scheduledRuns(
      id INTEGER PRIMARY KEY AUTOINCREMENT, task TEXT NOT NULL, slot INTEGER,
      started INTEGER NOT NULL, outcome TEXT NOT NULL, reason TEXT, thread TEXT,
      UNIQUE(task,slot));
    CREATE TABLE IF NOT EXISTS scheduledThreads(
      thread TEXT PRIMARY KEY, project TEXT NOT NULL, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS scheduledPause(
      id INTEGER PRIMARY KEY CHECK(id=1), paused INTEGER NOT NULL);
  `);
  // A run the last session left running ended with that session.
  db.run("UPDATE scheduledRuns SET outcome='interrupted',reason=? WHERE outcome='running'", [
    "W Code closed during this run.",
  ]);
  const rows = db.query<TaskRow, []>("SELECT id,data,cursor FROM scheduledTasks ORDER BY rowid");
  const row = db.query<TaskRow, [string]>("SELECT id,data,cursor FROM scheduledTasks WHERE id=?");
  const saveRow = db.query(
    "INSERT INTO scheduledTasks VALUES(?1,?2,?3) ON CONFLICT(id) DO UPDATE SET data=?2,cursor=?3",
  );
  const dropRow = db.query("DELETE FROM scheduledTasks WHERE id=?");
  const dropRuns = db.query("DELETE FROM scheduledRuns WHERE task=?");
  const moveCursor = db.query("UPDATE scheduledTasks SET cursor=? WHERE id=?");
  const addRun = db.query(
    "INSERT INTO scheduledRuns(task,slot,started,outcome,reason,thread) VALUES(?,?,?,?,?,?)",
  );
  const trimRuns = db.query(
    `DELETE FROM scheduledRuns WHERE task=?1 AND outcome<>'running' AND id NOT IN
      (SELECT id FROM scheduledRuns WHERE task=?1 ORDER BY id DESC LIMIT ${KEPT_RUNS})`,
  );
  const endRun = db.query(
    "UPDATE scheduledRuns SET outcome=?,reason=? WHERE thread=? AND outcome='running'",
  );
  const runsOf = db.query<RunRow, [string]>(
    `SELECT id,slot,started,outcome,reason,thread FROM scheduledRuns
      WHERE task=? ORDER BY id DESC LIMIT ${SHOWN_RUNS}`,
  );
  const working = db.query("SELECT 1 FROM scheduledRuns WHERE task=? AND outcome='running'");
  const taken = db.query("SELECT 1 FROM scheduledRuns WHERE task=? AND slot=?");
  const seeds = db.query<{ project: string; data: string }, []>(
    "SELECT project,data FROM scheduledThreads ORDER BY rowid",
  );
  const saveSeed = db.query("INSERT INTO scheduledThreads VALUES(?,?,?)");
  const dropSeed = db.query("DELETE FROM scheduledThreads WHERE thread=?");
  const pauseRow = db.query<{ paused: number }, []>("SELECT paused FROM scheduledPause");
  const paused = () => !!pauseRow.get()?.paused;

  const decode = ({ id, data, cursor }: TaskRow): Task => ({ ...JSON.parse(data), id, cursor });
  const all = () => rows.all().map(decode);
  function read(id: unknown) {
    const found = typeof id === "string" ? row.get(id) : null;
    return found ? decode(found) : undefined;
  }
  function record(
    task: string,
    at: Slot | undefined,
    outcome: string,
    reason?: string,
    thread?: string,
  ) {
    addRun.run(task, at?.slot ?? null, clock.now(), outcome, reason ?? null, thread ?? null);
    trimRuns.run(task);
  }
  const skip = db.transaction((task: Task, at: Slot | undefined, reason: string) => {
    if (!at || !taken.get(task.id, at.slot)) record(task.id, at, "skipped", reason);
    if (at) moveCursor.run(at.cursor, task.id);
  });

  let closed = false;
  let version = 0;
  let cancel: (() => void) | undefined;
  const waiters = new Set<() => void>();
  const firing = new Set<string>();
  function arm() {
    cancel?.();
    cancel = undefined;
    if (closed || paused()) return;
    const zone = clock.zone();
    const times = all().flatMap((task) => {
      const next = task.enabled && !firing.has(task.id) && nextRun(task.schedule, task.cursor, zone);
      return typeof next === "number" ? [next] : [];
    });
    if (times.length)
      cancel = clock.after(Math.min(Math.max(Math.min(...times) - clock.now(), 0), HEARTBEAT), tick);
  }
  function changed() {
    version++;
    for (const wake of waiters) wake();
    waiters.clear();
    arm();
  }
  /** Why a task cannot run now, or the project it runs in. */
  async function blocked(task: Task) {
    const project = deps.projects().find((item) => item.id === task.project);
    if (!project) return "The project is no longer in the list.";
    if (project.archived) return "The project is archived.";
    if (working.get(task.id)) return "The previous run was still working.";
    try {
      if (!statSync(project.root).isDirectory()) throw Error();
    } catch {
      return "The project folder is missing.";
    }
    // A turn of an added account looks for its CLI itself.
    if (!task.account && !(await deps.providers())[task.provider])
      return providerNames[task.provider] + " is not installed.";
    return project;
  }
  async function fire(task: Task, at?: Slot) {
    firing.add(task.id);
    try {
      const project = await blocked(task);
      if (closed) return;
      const current = read(task.id);
      // The task can be removed, switched off, paused or saved again while the checks ran.
      if (!current || (at && (!current.enabled || paused() || current.cursor !== task.cursor))) return;
      if (typeof project === "string") return skip(task, at, project);
      if (at && taken.get(task.id, at.slot)) return void moveCursor.run(at.cursor, task.id);
      const now = clock.now();
      const thread: Thread = {
        id: crypto.randomUUID(),
        project: project.id,
        title: task.name,
        provider: task.provider,
        account: task.account,
        model: task.model,
        access: task.access,
        scheduled: task.name,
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
      const job: Job = {
        id: thread.id,
        workspace: project.root,
        turnId: crypto.randomUUID(),
        provider: task.provider,
        account: task.account,
        model: task.model,
        access: task.access,
        prompt: task.prompt,
        userText: task.prompt,
        prepareWorkspace: true,
      };
      try {
        const { done } = await deps.start(job, () => {
          record(task.id, at, "running", undefined, thread.id);
          if (at) moveCursor.run(at.cursor, task.id);
          saveSeed.run(thread.id, thread.project, JSON.stringify(thread));
        });
        const end = (event: Ending) => {
          // A closing host interrupts the turn. The next start records that.
          if (closed) return;
          const failure = event.type === "end" ? null : event.value || "The agent stopped.";
          const outcome = failure === null ? "completed" : event.stoppedByUser ? "stopped" : "failed";
          endRun.run(outcome, failure, thread.id);
          changed();
        };
        void done.then(end, (error) => end({ type: "error", value: String(error) }));
      } catch (error) {
        if (!closed) skip(task, at, error instanceof Error ? error.message : String(error));
      }
    } finally {
      firing.delete(task.id);
      if (!closed) changed();
    }
  }
  function tick() {
    cancel = undefined;
    if (closed) return;
    let missed = false;
    if (!paused()) {
      const now = clock.now();
      const zone = clock.zone();
      for (const task of all()) {
        if (!task.enabled || firing.has(task.id)) continue;
        const owed = due(task.schedule, task.cursor, now, zone);
        if (owed.kind === "run") void fire(task, owed);
        if (owed.kind !== "missed") continue;
        skip(task, owed, "W Code was closed or scheduled tasks were paused at that time.");
        missed = true;
      }
    }
    if (missed) changed();
    else arm();
  }
  function run({ id, slot, started, outcome, reason, thread }: RunRow): TaskRun {
    const base = { id, started, ...(slot === null ? {} : { slot }) };
    return outcome === "skipped" || thread === null
      ? { ...base, outcome: "skipped", reason: reason ?? "" }
      : { ...base, outcome, thread, ...(reason ? { reason } : {}) };
  }
  function list(): TaskList {
    const zone = clock.zone();
    return {
      paused: paused(),
      zone,
      tasks: all().map(({ cursor, ...task }) => ({
        ...task,
        next: task.enabled ? nextRun(task.schedule, cursor, zone) : null,
        runs: runsOf.all(task.id).map(run),
      })),
    };
  }
  arm();
  return {
    methods: {
      async tasks() {
        return list();
      },
      async saveTask(input: unknown, id?: string | null) {
        const settings = parseTask(input);
        const previous = read(id);
        if (id != null && !previous) throw Error("This task no longer exists.");
        if (!deps.projects().some((project) => project.id === settings.project))
          throw Error("Choose a project.");
        const now = clock.now();
        // A new schedule, or a task switched back on, counts from now. Runs it passed stay passed.
        const restart =
          !previous ||
          !sameSchedule(previous.schedule, settings.schedule) ||
          (settings.enabled && !previous.enabled);
        if (restart && settings.enabled && nextRun(settings.schedule, now, clock.zone()) === null)
          throw Error("The run time has passed. Pick a time in the future.");
        saveRow.run(
          previous?.id ?? crypto.randomUUID(),
          JSON.stringify(settings),
          restart ? now : previous.cursor,
        );
        changed();
        return list();
      },
      async removeTask(id: string) {
        db.transaction(() => {
          dropRow.run(id);
          dropRuns.run(id);
        })();
        changed();
        return list();
      },
      /** Runs a task once, now. Its schedule stays as it is. */
      async runTask(id: string) {
        const task = read(id);
        if (!task) throw Error("This task no longer exists.");
        if (firing.has(task.id)) throw Error("This task is already starting a run.");
        await fire(task);
        return list();
      },
      async pauseTasks(pause: boolean) {
        if (typeof pause !== "boolean") throw Error("Invalid request");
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
    /** Called in the transaction that saves these threads. */
    delivered(threads: Thread[]) {
      for (const thread of threads) if (thread.scheduled !== undefined) dropSeed.run(thread.id);
    },
    forget(thread: string) {
      dropSeed.run(thread);
    },
    close() {
      closed = true;
      cancel?.();
      for (const wake of waiters) wake();
      waiters.clear();
    },
  };
}
