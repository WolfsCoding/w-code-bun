import { Fragment, useState } from "react";
import { ChevronRight } from "lucide-react";
import type { ScheduledTask, StepRun, TaskList, TaskRun } from "../../../packages/tasks";
import { call } from "../app/api";
import { t } from "../i18n";
import { runLabel } from "./model";

type Shared = {
  when: (time: number) => string;
  /** Shows a thread. Undefined when it is gone. */
  opener: (thread: string) => (() => void) | undefined;
};
function OpenThread({ open }: { open?: () => void }) {
  return open ? (
    <button className="pref-action" onClick={open}>
      {t("Open thread")}
    </button>
  ) : (
    <span className="st-gone">{t("Thread removed")}</span>
  );
}
function StepRow({ run, step, when, opener }: Shared & { run: number; step: StepRun }) {
  const [result, setResult] = useState<string>();
  const { step: n } = step;
  const shown = result !== undefined;
  async function toggle() {
    if (shown) return setResult(undefined);
    try {
      setResult((await call("stepResult", run, n)) || t("This step ended without a message."));
    } catch (error) {
      setResult(error instanceof Error ? t(error.message) : String(error));
    }
  }
  return (
    <>
      <li data-outcome={step.outcome}>
        <span>{t("Step {n}", { n })}</span>
        <span className="st-outcome">
          {runLabel(step)}
          {step.again !== undefined && " · " + t("Next try {when}", { when: when(step.again) })}
          {step.attempt > 1 && " · " + t("Attempt {n}", { n: step.attempt })}
        </span>
        {step.outcome === "completed" && (
          <button
            className="pref-action"
            aria-label={t("Result of step {n}", { n })}
            aria-expanded={shown}
            onClick={toggle}
          >
            {shown ? t("Hide result") : t("Show result")}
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
            (run.about ? run.about + " · " : (run.webhook ? t("On webhook.") : t("Run by hand.")) + " ")}
          {runLabel(run)}
        </span>
        {flow && run.outcome === "running" && (
          <button
            className="pref-action"
            onClick={() => apply(call(run.pausing ? "resumeRun" : "pauseRun", run.id))}
          >
            {run.pausing ? t("Do not pause") : t("Pause")}
          </button>
        )}
        {run.outcome === "paused" && (
          <>
            <button className="pref-action" onClick={() => apply(call("stopRun", run.id))}>
              {t("End run")}
            </button>
            {!run.steps.some((step) => step.question) && (
              <button className="pref-action" onClick={() => apply(call("resumeRun", run.id))}>
                {t("Resume")}
              </button>
            )}
          </>
        )}
        {"thread" in run && <OpenThread open={opener(run.thread)} />}
      </li>
      {flow && run.steps.length > 0 && (
        <li className="st-steps">
          <ol aria-label={t("Steps of the run on {when}", { when: when(run.started) })}>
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
        {t("Recent runs")}
      </summary>
      <ul aria-label={t("Recent runs of {name}", { name: task.name })}>
        {task.runs.map((run) => (
          <Fragment key={run.id}>
            <RunRow run={run} {...shared} />
          </Fragment>
        ))}
      </ul>
    </details>
  );
}
