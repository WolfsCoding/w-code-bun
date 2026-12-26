import { X } from "@w-code/icons";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { TextField } from "../ui/TextField";
import "./providers.css";

/** The arguments of a command, one per row and each passed as it is written. After T3 Code's ArgumentRows. */
export function ArgumentRows({
  rows,
  placeholder,
  change,
  blur,
}: {
  rows: string[];
  placeholder: string;
  /** `removed` when a row went away, which ends an edit. */
  change: (rows: string[], removed?: boolean) => void;
  blur?: () => void;
}) {
  if (!rows.length) return null;
  return (
    <div className="argument-rows">
      {rows.map((arg, i) => (
        <div key={i}>
          <TextField
            size="sm"
            code
            aria-label={t("Argument {number}", { number: i + 1 })}
            placeholder={placeholder}
            autoComplete="off"
            spellCheck={false}
            value={arg}
            onChange={(e) => change(rows.with(i, e.target.value))}
            onBlur={blur}
          />
          <Button
            size="icon-sm"
            variant="danger"
            data-tip
            aria-label={t("Remove argument {number}", { number: i + 1 })}
            onClick={() => change(rows.toSpliced(i, 1), true)}
          >
            <X />
          </Button>
        </div>
      ))}
    </div>
  );
}
