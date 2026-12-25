import { Check, Circle, LoaderCircle, X } from "@w-code/icons";
import type { Run } from "./publishRun";

const icons = {
  waiting: [Circle, "Not done"],
  running: [LoaderCircle, "Running"],
  done: [Check, "Done"],
  failed: [X, "Failed"],
} as const;

/** Every step of a commit, push and pull request, with what was done when it stopped. */
export function RunSteps({ run, form, close }: { run: Run; form: () => void; close: () => void }) {
  const { steps, active, cancel, problem, notes } = run;
  return (
    <section className="changes-run" aria-label="Git progress">
      <ol role="status">
        {steps.map(({ id, state, text }) => {
          const [Icon, label] = icons[state];
          return (
            <li key={id} data-state={state}>
              <Icon role="img" aria-label={label} className={state === "running" ? "spin" : undefined} />
              <span>{text}</span>
            </li>
          );
        })}
      </ol>
      {problem && <p role="alert">{problem}</p>}
      {notes.map((note) => (
        <p className="muted" key={note}>
          {note}
        </p>
      ))}
      {(cancel || !active) && (
        <div className="row">
          {cancel && <button onClick={cancel}>Cancel</button>}
          {!active && steps.some((step) => step.id === "pull" && step.state === "failed") && (
            <button onClick={form}>Fill in the pull request</button>
          )}
          {!active && <button onClick={close}>Dismiss</button>}
        </div>
      )}
    </section>
  );
}
