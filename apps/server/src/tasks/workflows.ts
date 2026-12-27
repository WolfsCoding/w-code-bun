import { Effect, Result } from "effect";
import type { TaskError, TaskScope } from "./runtime";
import type { Database } from "bun:sqlite";
import { stepGroups, type FlowStep, type StepRun, type TaskSettings } from "@w-code/tasks";
import { fillPrompt, fillQuestion, type WebhookRequest } from "@w-code/tasks/template";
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
type Work = { thread: string; done: Effect.Effect<StepEnd> };
type Deps = {
  enabled: () => boolean;
  jobs: TaskScope;
  now: () => number;
  steps: ReturnType<typeof taskSteps>;
  /** Starts a step in a new thread. `claim` runs in the transaction that records its turn. */
  start: (
    flow: Flow,
    step: number,
    prompt: string,
    claim: (thread: string) => void,
  ) => Effect.Effect<Work, TaskError>;
  /** Goes on with the turn of a step that a restart cut short. Undefined when that cannot be done. */
  goOn: (flow: Flow, step: number, thread: string) => Effect.Effect<Work | undefined, TaskError>;
  stop: (thread: string) => void;
  /** Called when a run starts no further step for now, or ever. */
  settle: (run: number, outcome: "paused" | "completed" | "stopped", reason: string | null) => void;
  changed: () => void;
};
// As T3 Code waits before it tries a failed step again.
const waits = [5, 20, 80].map((minutes) => minutes * 60000);
const cut = "W Code closed during this step.";
const maxAnswer = 20000;

/** The step with this number. The first one is the task itself. */
const partOf = (task: TaskSettings, step: number): FlowStep =>
  step === 1 ? task : task.steps![step - 2];
export function stepOf(task: TaskSettings, step: number) {
  const part = partOf(task, step);
  if ("ask" in part) throw Error("This step has no agent.");
  return part;
}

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
  // Why a step of a run could not start. The run pauses once the steps beside it are done.
  const refused = new Map<number, string>();
  function read(run: number, outcome: "running" | "paused") {
    const row = one.get(run);
    return row?.outcome === outcome
      ? { ...(JSON.parse(row.data) as Flow), hold: !!row.hold }
      : undefined;
  }
  function settle(run: number, outcome: "paused" | "completed" | "stopped", reason: string | null) {
    stopping.delete(run);
    refused.delete(run);
    saveHold.run(0, run);
    if (outcome === "stopped") steps.withdraw(run);
    deps.settle(run, outcome, reason);
  }
  /** Starts what comes next in a run, or settles it once nothing in it works anymore. */
  function advance(run: number): Effect.Effect<void> {
    return Effect.gen(function* () {
      if (closed) return;
      const flow = read(run, "running");
      if (!flow) return;
      const done = new Map(steps.of(run).map((step) => [step.step, step]));
      const busy = working.get(run);
      const open = stepGroups(flow.task.steps!)
        .map((group) => group.filter((step) => done.get(step)?.outcome !== "completed"))
        .find((group) => group.length);
      const halt = stopping.has(run) || flow.hold || refused.has(run);
      if (open && !halt) {
        if (!deps.enabled()) return;
        const ready = open.filter((step) => {
          const { outcome, again = 0 } = done.get(step) ?? {};
          return !busy?.has(step) && (!outcome || (outcome === "retrying" && again <= deps.now()));
        });
        if (ready.length) {
          yield* Effect.forEach(ready, (step) => begin(run, flow, step), {
            concurrency: "unbounded",
            discard: true,
          });
          return yield* advance(run);
        }
      }
      if (busy) return;
      if (!open) return settle(run, "completed", null);
      if (stopping.has(run))
        return settle(run, "stopped", `${done.has(open[0]) ? "At" : "Before"} step ${open[0]}.`);
      // A step that waits for its next try goes on beside one that is stuck.
      if (!halt && open.some((step) => done.get(step)?.outcome === "retrying")) return deps.changed();
      const stuck = open.find((step) => done.has(step) && done.get(step)!.outcome !== "retrying");
      const { outcome, reason = "Stopped." } = (stuck && done.get(stuck)) || {};
      if (refused.has(run)) settle(run, "paused", refused.get(run)!);
      else if (outcome === "asking") settle(run, "paused", `Step ${stuck} waits for your answer.`);
      else settle(run, "paused", stuck ? `Step ${stuck}: ${reason}` : null);
    });
  }
  const begin = Effect.fn("tasks.begin")(function* (run: number, flow: Flow, step: number) {
    const groups = stepGroups(flow.task.steps!);
    const before = groups.slice(
      0,
      groups.findIndex((group) => group.includes(step)),
    );
    const results: string[] = [];
    for (const earlier of before.flat()) results[earlier - 1] = steps.result(run, earlier);
    const filling = { request: flow.request, results, previous: before.at(-1) };
    const part = partOf(flow.task, step);
    if ("ask" in part) {
      steps.ask(run, step, deps.now(), fillQuestion(part.ask, filling).slice(0, maxAnswer));
      return deps.changed();
    }
    enter(run, step);
    const work = yield* Effect.result(
      deps.start(flow, step, fillPrompt(part.prompt, filling), (thread) => {
        // The task can be removed, and the run stopped, while the step was being checked.
        if (!read(run, "running")) throw Error("The task was removed.");
        if (stopping.has(run)) throw Error("Stopped");
        if (!deps.enabled()) throw Error("Workflows are off.");
        steps.start(run, step, deps.now(), thread);
        move.run(thread, run);
      }),
    );
    if (Result.isSuccess(work)) follow(run, step, flow, work.success);
    else {
      leave(run, step);
      // It would fail the same way at once, so it is not tried again.
      if (!closed && deps.enabled() && one.get(run) && !refused.has(run))
        refused.set(run, `Step ${step}: ${work.failure.message}`);
    }
  });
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
    deps.jobs.fork(
      Effect.gen(function* () {
        const { outcome, reason, result } = yield* done;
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
        yield* advance(run);
      }),
    );
  }
  const threads = () =>
    going
      .all()
      .flatMap(({ run }) =>
        steps
          .of(run)
          .flatMap(({ step, outcome, thread }) =>
            outcome === "running" && thread ? [{ run, step, thread }] : [],
          ),
      );
  /** Goes on with the runs the last session left, in the threads of their steps where it can. */
  const recover = Effect.gen(function* () {
    if (closed) return;
    const left = threads();
    const runs = going.all();
    for (const { run, step } of left) enter(run, step);
    yield* Effect.forEach(
      left,
      ({ run, step, thread }) =>
        Effect.gen(function* () {
          const flow = read(run, "running")!;
          const work = yield* deps
            .goOn(flow, step, thread)
            .pipe(Effect.catch(() => Effect.succeed(undefined)));
          if (closed) return;
          if (work) return follow(run, step, flow, work);
          steps.end(run, step, "interrupted", cut);
          leave(run, step);
        }),
      { concurrency: "unbounded", discard: true },
    );
    yield* Effect.forEach(runs, ({ run }) => advance(run), { concurrency: "unbounded", discard: true });
  });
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
        if (outcome === "running" && thread && working.get(run)?.has(step)) deps.stop(thread);
      deps.jobs.fork(advance(run));
    },
    /** Starts no further step in a run. The one that works goes on to its end. */
    pause(run: number) {
      if (!read(run, "running")) throw Error("This run is not going on.");
      saveHold.run(1, run);
      deps.changed();
      deps.jobs.fork(advance(run));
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
      await deps.jobs.run(advance(run));
    },
    /** Answers the question of a step, and goes on with its run. */
    async answer(run: number, step: number, input: unknown) {
      const text = typeof input === "string" ? input.trim() : "";
      if (!text) throw Error("Enter an answer.");
      if (text.length > maxAnswer) throw Error("Enter a shorter answer.");
      db.transaction(() => {
        const paused = read(run, "paused");
        if (!(paused ?? read(run, "running")) || !steps.answer(run, step, text))
          throw Error("This question no longer waits for an answer.");
        if (paused) resume.run(run);
      })();
      deps.changed();
      await deps.jobs.run(advance(run));
    },
    /** The steps of a run with what they ask. */
    steps(run: number): StepRun[] {
      const row = one.get(run);
      const flow: Flow | undefined = row && JSON.parse(row.data);
      return steps.of(run).map((step) => {
        const part = flow && step.outcome === "asking" && partOf(flow.task, step.step);
        return part && "ask" in part
          ? { ...step, question: { text: steps.result(run, step.step), choices: part.choices } }
          : step;
      });
    },
    /** What the page shows of a run besides its steps. Undefined when it is not one of a workflow. */
    held: (run: number) => one.get(run)?.hold,
    /** When the next failed step is tried again, and what does that. */
    next: () =>
      going
        .all()
        // One that is to halt starts no step, so its time would come again and again.
        .filter(({ run }) => !stopping.has(run) && !refused.has(run) && !one.get(run)?.hold)
        .flatMap(({ run }) => steps.of(run))
        .flatMap(({ outcome, again }) => (outcome === "retrying" && again !== undefined ? [again] : [])),
    retry() {
      for (const { run } of going.all()) deps.jobs.fork(advance(run));
    },
    prune: () => void prune.run(),
    close() {
      closed = true;
    },
  };
}
