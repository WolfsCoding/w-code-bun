import { maxTaskPrompt, type AskStep } from "@w-code/tasks";
import { t } from "../i18n";
import { Select } from "../ui/Select";
import { TextArea, TextField } from "../ui/TextField";
import { choicesOf, choicesText } from "./model";

const tries = () =>
  [
    ["0", t("Pause the run")],
    ["1", t("Try once more, then pause")],
    ["2", t("Try 2 more times, then pause")],
    ["3", t("Try 3 more times, then pause")],
  ] as const;

type OrderProps = { number: number; value?: true; change: (together: true | undefined) => void };
export function OrderField({ number, value, change }: OrderProps) {
  const n = number - 1;
  return (
    <div className="st-field">
      <span className="pj-picker-label">{t("Starts")}</span>
      <Select
        label={t("Starts")}
        value={value ? "with" : "after"}
        options={
          [
            ["after", t("After step {n}", { n })],
            ["with", t("Together with step {n}", { n })],
          ] as const
        }
        onChange={(order) => change(order === "with" || undefined)}
      />
      {value && (
        <p className="st-note">
          {t(
            "They work in the same folder at the same time. The next step starts when all of them are done, and its {{previous}} has all their results.",
          )}
        </p>
      )}
    </div>
  );
}
type AskProps = { value: AskStep; change: (patch: Partial<AskStep>) => void };
export function AskFields({ value, change }: AskProps) {
  return (
    <>
      <div className="st-field">
        <label className="st-field">
          <span className="pj-picker-label">{t("Question")}</span>
          <TextArea
            rows={3}
            maxLength={maxTaskPrompt}
            value={value.ask}
            onChange={(e) => change({ ask: e.target.value })}
          />
        </label>
        <p className="st-note">
          {t("The run waits for your answer. The next step gets it as {{previous}}.")}
        </p>
      </div>
      <label className="st-field">
        <span className="pj-picker-label">{t("Answers to choose from (optional)")}</span>
        <TextField
          autoComplete="off"
          placeholder={t("Yes, No")}
          value={choicesText(value.choices)}
          onChange={(e) => change({ choices: choicesOf(e.target.value) })}
        />
      </label>
    </>
  );
}
type RetryProps = { value?: number; change: (retries: number | undefined) => void };
export function RetryField({ value = 0, change }: RetryProps) {
  return (
    <div className="st-field">
      <span className="pj-picker-label">{t("If it fails")}</span>
      <Select
        label={t("If it fails")}
        value={String(value)}
        options={tries()}
        onChange={(times) => change(+times || undefined)}
      />
      {value > 0 && (
        <p className="st-note">
          {t("Each try is a new thread. The first comes after 5 minutes, the next after 20 and 80.")}
        </p>
      )}
    </div>
  );
}
