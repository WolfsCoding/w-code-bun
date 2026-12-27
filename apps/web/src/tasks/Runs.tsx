import { Fragment, useState } from "react";
import { ChevronRight } from "@w-code/icons";
import type { ScheduledTask, StepRun, TaskList, TaskRun } from "@w-code/tasks";
import { call } from "../app/api";
import { runLabel } from "./model";

type Shared = {
  when: (time: number) => string;
  /** Shows a thread. Undefined when it is gone. */
  opener: (thread: string) => (() => void) | undefined;
};
function OpenThread({ open }: { open?: () => void }) {
  return open ? (
    <button className="pref-action" onClick={open}>
      Open thread
    </button>
  ) : (
    <span className="st-gone">Thread removed</span>
  );
}
function StepRow({ run, step, when, opener }: Shared & { run: number; step: StepRun }) {
  const [result, setResult] = useState<string>();
  const { step: n } = step;
  const shown = result !== undefined;
  async function toggle() {
    if (shown) return setResult(undefined);
    try {
      setResult((await call("stepResult", run, n)) || "This step ended without a message.");
    } catch (error) {
      setResult(error instanceof Error ? error.message : String(error));
    }
  }
  return (
    <>
      <li data-outcome={step.outcome}>
        <span>{`Step ${n}`}</span>
        <span className="st-outcome">
          {runLabel(step)}
          {step.again !== undefined && " · " + `Next try ${when(step.again)}`}
          {step.attempt > 1 && " · " + `Attempt ${step.attempt}`}
        </span>
        {step.outcome === "completed" && (
          <button
            className="pref-action"
            aria-label={`Result of step ${n}`}
            aria-expanded={shown}
            onClick={toggle}
          >
            {shown ? "Hide result" : "Show result"}
          </button>
        )}
        {step.thread !== undefined && <OpenThread open={opener(step.thread)} />}
      </li>
      {shown && (
        <li className="st-result">
          <pre tabIndex={0}>{result}</pre>
        </li>
      )}
    </>
  );
}
type Props = Shared & {
  task: ScheduledTask;
  /** Shows what the host answers, or why it refused. */
  apply: (request: Promise<TaskList>) => void;
};
function RunRow({ run, when, opener, apply }: Omit<Props, "task"> & { run: TaskRun }) {
  const flow = "steps" in run;
  return (
    <>
      <li data-outcome={run.outcome}>
        <span>{when(run.started)}</span>
        <span className="st-outcome">
          {run.slot === undefined &&
            (run.about ? run.about + " · " : (run.webhook ? "On webhook." : "Run by hand.") + " ")}
          {runLabel(run)}
        </span>
        {flow && run.outcome === "running" && (
          <button
            className="pref-action"
            onClick={() => apply(call(run.pausing ? "resumeRun" : "pauseRun", run.id))}
          >
            {run.pausing ? "Do not pause" : "Pause"}
          </button>
        )}
        {run.outcome === "paused" && (
          <>
            <button className="pref-action" onClick={() => apply(call("stopRun", run.id))}>
              End run
            </button>
            {!run.steps.some((step) => step.question) && (
              <button className="pref-action" onClick={() => apply(call("resumeRun", run.id))}>
                Resume
              </button>
            )}
          </>
        )}
        {"thread" in run && <OpenThread open={opener(run.thread)} />}
      </li>
      {flow && run.steps.length > 0 && (
        <li className="st-steps">
          <ol aria-label={`Steps of the run on ${when(run.started)}`}>
            {run.steps.map((step) => (
              <StepRow key={step.step} run={run.id} {...{ step, when, opener }} />
            ))}
          </ol>
        </li>
      )}
    </>
  );
}
/** The latest runs of a task, with the steps of each when it is a workflow. */
export function Runs({ task, ...shared }: Props) {
  return (
    <details className="pref-licenses st-runs" open={!!task.steps}>
      <summary>
        <ChevronRight />
        Recent runs
      </summary>
      <ul aria-label={`Recent runs of ${task.name}`}>
        {task.runs.map((run) => (
          <Fragment key={run.id}>
            <RunRow run={run} {...shared} />
          </Fragment>
        ))}
      </ul>
    </details>
  );
}
