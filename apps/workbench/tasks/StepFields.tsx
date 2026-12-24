import { t } from "../i18n";
import { Select } from "../ui/Select";

const tries = () =>
  [
    ["0", t("Pause the run")],
    ["1", t("Try once more, then pause")],
    ["2", t("Try 2 more times, then pause")],
    ["3", t("Try 3 more times, then pause")],
  ] as const;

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
