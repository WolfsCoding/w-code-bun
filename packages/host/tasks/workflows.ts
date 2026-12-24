import type { Database } from "bun:sqlite";
import type { TaskSettings, TaskStep } from "../../tasks";
import { fillPrompt, type WebhookRequest } from "../../tasks/template";
import type { taskSteps } from "./taskSteps";

/** What a run of a workflow works with until it ends, however its task is edited meanwhile. */
export type Flow = {
  task: TaskSettings;
  request?: WebhookRequest;
  worktree?: string;
};
export type StepEnd = {
  outcome: "completed" | "failed" | "stopped";
  reason: string | null;
  result: string;
};
type Work = { thread: string; done: Promise<StepEnd> };
type Deps = {
  now: () => number;
  steps: ReturnType<typeof taskSteps>;
  /** Starts a step in a new thread. `claim` runs in the transaction that records its turn. */
  start: (flow: Flow, step: number, prompt: string, claim: (thread: string) => void) => Promise<Work>;
  /** Goes on with the turn of a step that a restart cut short. Undefined when that cannot be done. */
  goOn: (flow: Flow, step: number, thread: string) => Promise<Work | undefined>;
  stop: (thread: string) => void;
  /** Called when a run starts no further step for now, or ever. */
  settle: (run: number, outcome: "paused" | "completed" | "stopped", reason: string | null) => void;
  changed: () => void;
};
// As T3 Code waits before it tries a failed step again.
const waits = [5, 20, 80].map((minutes) => minutes * 60000);
const cut = "W Code closed during this step.";

/** The step with this number. The first one is the task itself. */
export const stepOf = (task: TaskSettings, step: number): TaskStep =>
  step === 1 ? task : task.steps![step - 2];

/**
 * The runs of workflows, from step to step. What a run has done and what it works with are in the
 * database, so `advance` can always tell from there what comes next, also after a restart.
 */
export function workflowRuns(db: Database, deps: Deps) {
  const { steps } = deps;
  db.exec(`
    CREATE TABLE IF NOT EXISTS workflowRuns(
      run INTEGER PRIMARY KEY, data TEXT NOT NULL, hold INTEGER NOT NULL DEFAULT 0);
  `);
  type Row = { data: string; hold: number; outcome: string };
  const add = db.query("INSERT INTO workflowRuns(run,data) VALUES(?,?)");
  const one = db.query<Row, [number]>(
    "SELECT w.data,w.hold,r.outcome FROM workflowRuns w JOIN scheduledRuns r ON r.id=w.run WHERE w.run=?",
  );
  const saveHold = db.query("UPDATE workflowRuns SET hold=? WHERE run=?");
  const going = db.query<{ run: number }, []>(
    "SELECT w.run FROM workflowRuns w JOIN scheduledRuns r ON r.id=w.run WHERE r.outcome='running'",
  );
  const resume = db.query("UPDATE scheduledRuns SET outcome='running',reason=NULL WHERE id=?");
  const move = db.query("UPDATE scheduledRuns SET thread=? WHERE id=?");
  const prune = db.query("DELETE FROM workflowRuns WHERE run NOT IN (SELECT id FROM scheduledRuns)");
  let closed = false;
  // The steps of each run that this session is starting or running.
  const working = new Map<number, Set<number>>();
  const stopping = new Set<number>();
  function read(run: number, outcome: "running" | "paused") {
    const row = one.get(run);
    return row?.outcome === outcome
      ? { ...(JSON.parse(row.data) as Flow), hold: !!row.hold }
      : undefined;
  }
  function settle(run: number, outcome: "paused" | "completed" | "stopped", reason: string | null) {
    stopping.delete(run);
    saveHold.run(0, run);
    deps.settle(run, outcome, reason);
  }
  /** Starts what comes next in a run, once nothing in it works anymore, or settles it. */
  async function advance(run: number): Promise<void> {
    const flow = read(run, "running");
    if (closed || !flow || working.get(run)?.size) return;
    const done = steps.of(run);
    const next = done.find((step) => step.outcome !== "completed") ?? { step: done.length + 1 };
    if (stopping.has(run)) {
      const at = "outcome" in next ? "At" : "Before";
      return settle(run, "stopped", `${at} step ${next.step}.`);
    }
    if (next.step > flow.task.steps!.length + 1) return settle(run, "completed", null);
    if (flow.hold) return settle(run, "paused", null);
    if ("outcome" in next) {
      if (next.outcome !== "retrying")
        return settle(run, "paused", `Step ${next.step}: ${next.reason ?? "Stopped."}`);
      if (next.again! > deps.now()) return deps.changed();
    }
    await begin(run, flow, next.step);
  }
  async function begin(run: number, flow: Flow, step: number) {
    enter(run, step);
    try {
      const results = Array.from({ length: step - 1 }, (_, i) => steps.result(run, i + 1));
      const prompt = fillPrompt(stepOf(flow.task, step).prompt, { request: flow.request, results });
      const work = await deps.start(flow, step, prompt, (thread) => {
        // The task can be removed, and the run stopped, while the step was being checked.
        if (!read(run, "running")) throw Error("The task was removed.");
        if (stopping.has(run)) throw Error("Stopped");
        steps.start(run, step, deps.now(), thread);
        move.run(thread, run);
      });
      follow(run, step, flow, work);
    } catch (error) {
      leave(run, step);
      if (closed || !read(run, "running")) return;
      if (stopping.has(run)) return settle(run, "stopped", `Before step ${step}.`);
      // It would fail the same way at once, so it is not tried again.
      settle(run, "paused", `Step ${step}: ${error instanceof Error ? error.message : String(error)}`);
    }
  }
  function enter(run: number, step: number) {
    working.set(run, (working.get(run) ?? new Set()).add(step));
  }
  function leave(run: number, step: number) {
    working.get(run)?.delete(step);
    if (!working.get(run)?.size) working.delete(run);
  }
  function follow(run: number, step: number, flow: Flow, { thread, done }: Work) {
    deps.changed();
    if (stopping.has(run)) deps.stop(thread);
    void done.then(({ outcome, reason, result }) => {
      // A closing host interrupts the turn. The next start goes on from there.
      if (closed) return;
      leave(run, step);
      if (!one.get(run)) return deps.settle(run, "stopped", null);
      const { attempt = 1 } = steps.of(run).find((item) => item.step === step) ?? {};
      const { retries = 0 } = stepOf(flow.task, step);
      if (outcome === "failed" && attempt <= retries)
        steps.end(run, step, "retrying", reason, "", deps.now() + waits[attempt - 1]);
      else steps.end(run, step, outcome, reason, result);
      deps.changed();
      void advance(run);
    });
  }
  const threads = () =>
    going
      .all()
      .flatMap(({ run }) =>
        steps
          .of(run)
          .flatMap(({ step, outcome, thread }) =>
            outcome === "running" ? [{ run, step, thread }] : [],
          ),
      );
  /** Goes on with the runs the last session left, in the threads of their steps where it can. */
  async function recover() {
    const left = threads();
    const runs = going.all();
    for (const { run, step } of left) enter(run, step);
    await Promise.all(
      left.map(async ({ run, step, thread }) => {
        const flow = read(run, "running")!;
        const work = await deps.goOn(flow, step, thread).catch(() => undefined);
        if (closed) return;
        if (work) return follow(run, step, flow, work);
        steps.end(run, step, "interrupted", cut);
        leave(run, step);
      }),
    );
    for (const { run } of runs) void advance(run);
  }
  return {
    advance,
    /** Lets a recorded run start its steps through `advance`. */
    create: (run: number, flow: Flow) => add.run(run, JSON.stringify(flow)),
    recover,
    /** Whether the turn in this thread is a step's that a run waits for. */
    holds: (thread: string) => threads().some((item) => item.thread === thread),
    /** Ends a run, with the turns of its steps. */
    stop(run: number) {
      if (read(run, "paused")) return settle(run, "stopped", "While it was paused.");
      if (!read(run, "running")) return;
      stopping.add(run);
      for (const { step, outcome, thread } of steps.of(run))
        if (outcome === "running" && working.get(run)?.has(step)) deps.stop(thread);
      void advance(run);
    },
    /** Starts no further step in a run. The one that works goes on to its end. */
    pause(run: number) {
      if (!read(run, "running")) throw Error("This run is not going on.");
      saveHold.run(1, run);
      deps.changed();
      void advance(run);
    },
    /** Goes on with a paused run, from the step that did not complete. */
    async resume(run: number) {
      if (read(run, "running")) {
        // It was asked to pause and has not come to it.
        saveHold.run(0, run);
        return deps.changed();
      }
      if (!read(run, "paused")) throw Error("This run is not paused.");
      db.transaction(() => {
        steps.reset(run);
        resume.run(run);
      })();
      await advance(run);
    },
    /** What the page shows of a run besides its steps. Undefined when it is not one of a workflow. */
    held: (run: number) => one.get(run)?.hold,
    /** When the next failed step is tried again, and what does that. */
    next: () =>
      going
        .all()
        .flatMap(({ run }) => steps.of(run))
        .flatMap(({ outcome, again }) => (outcome === "retrying" && again !== undefined ? [again] : [])),
    retry() {
      for (const { run } of going.all()) void advance(run);
    },
    prune: () => void prune.run(),
    close() {
      closed = true;
    },
  };
}
