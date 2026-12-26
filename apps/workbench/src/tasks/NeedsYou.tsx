import { useState } from "react";
import type { StepRun, TaskList } from "@w-code/tasks";
import { call } from "../app/api";
import { t } from "../i18n";
import { Group } from "../settings/Controls";
import { TextArea } from "../ui/TextField";
import { runLabel, type Needed } from "./model";

type Props = {
  items: Needed[];
  when: (time: number) => string;
  /** Shows what the host answers, or why it refused. */
  apply: (request: Promise<TaskList>) => void;
};
type QuestionProps = { step: StepRun; answer: (text: string) => void };
function Question({ step: { step: n, question }, answer }: QuestionProps) {
  const [note, setNote] = useState("");
  const { text, choices } = question!;
  const send = (choice?: string) => answer([choice, note.trim()].filter(Boolean).join("\n\n"));
  return (
    <form
      className="st-question"
      aria-label={t("Question of step {n}", { n })}
      onSubmit={(e) => {
        e.preventDefault();
        if (note.trim()) send();
      }}
    >
      <pre tabIndex={0}>{text}</pre>
      <TextArea
        aria-label={t("Your answer")}
        placeholder={choices.length ? t("Add a note (optional)") : t("Your answer")}
        rows={2}
        maxLength={10000}
        value={note}
        onChange={(e) => setNote(e.target.value)}
      />
      <div>
        {choices.map((choice) => (
          <button key={choice} type="button" className="pref-action" onClick={() => send(choice)}>
            {choice}
          </button>
        ))}
        {!choices.length && (
          <button className="pref-action" disabled={!note.trim()}>
            {t("Send answer")}
          </button>
        )}
      </div>
    </form>
  );
}
/** The runs of workflows that wait for the user, above the workflows themselves. */
export function NeedsYou({ items, when, apply }: Props) {
  if (!items.length) return null;
  return (
    <Group title={t("Needs you")}>
      {items.map(({ task, run, asking }) => (
        <div key={run.id} className="pref-row st-needs">
          <div>
            <h3>{task.name}</h3>
            <p>
              {when(run.started)}
              {!asking.length && " · " + runLabel(run)}
            </p>
          </div>
          <div className="pref-control pj-controls">
            <button className="pref-action" onClick={() => apply(call("stopRun", run.id))}>
              {t("End run")}
            </button>
            {!asking.length && (
              <button className="pref-action" onClick={() => apply(call("resumeRun", run.id))}>
                {t("Resume")}
              </button>
            )}
          </div>
          {asking.map((step) => (
            <Question
              key={step.step}
              step={step}
              answer={(text) => apply(call("answerRun", run.id, step.step, text))}
            />
          ))}
        </div>
      ))}
    </Group>
  );
}
