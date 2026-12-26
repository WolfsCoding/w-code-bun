import { useState } from "react";
import { Lock, Plus, X } from "@w-code/icons";
import type { AccountProblem } from "@w-code/agents/accounts";
import {
  draftValues,
  inputValues,
  newValue,
  type McpInputValue,
  type McpValue,
  type McpValueDraft,
} from "@w-code/mcp";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { useSaveMark } from "../ui/SaveMark";
import { TextField } from "../ui/TextField";
import { Row } from "./Controls";
import { LockOpen } from "./icons";

const nameOf = ({ name }: { name: string }) => name.trim().toUpperCase();
const isKept = ({ saved, value }: McpValueDraft) => saved !== undefined && !value;
const isFilled = (row: McpValueDraft) => !!row.name.trim() && (!!row.value || isKept(row));

/** The rows after a save or a change from elsewhere. What is not filled in yet stays. */
function merge(rows: McpValueDraft[], before: McpValue[], after: McpValue[]) {
  const stored = draftValues(after);
  const kept = rows.flatMap((row) => {
    const now = stored.find((value) => nameOf(value) === nameOf(row));
    if (now) return [{ ...now, key: row.key }];
    return isFilled(row) && before.some((value) => nameOf(value) === nameOf(row)) ? [] : [row];
  });
  return [...kept, ...stored.filter((value) => !rows.some((row) => nameOf(row) === nameOf(value)))];
}

type Props = {
  saved: McpValue[];
  save: (env: McpInputValue[]) => void | Promise<unknown>;
  check: (env: McpInputValue[]) => AccountProblem | undefined;
};
/** The variables of an account, each saved when its field is left, after T3 Code's ProviderEnvironmentSection. */
export function ProviderVariables({ saved, save, check }: Props) {
  const { save: run, mark } = useSaveMark();
  const [added, setAdded] = useState<string>();
  const [rows, setRows] = useState(() => draftValues(saved));
  const [seen, setSeen] = useState(saved);
  const [problem, setProblem] = useState<{ key: string; message: string }>();
  if (JSON.stringify(seen) !== JSON.stringify(saved)) {
    setSeen(saved);
    setRows(merge(rows, seen, saved));
  }
  function publish(next: McpValueDraft[]) {
    const filled = next.filter(isFilled);
    const env = inputValues(filled);
    const found = check(env);
    setProblem(found && { key: filled[found.index ?? 0]?.key ?? "", message: t(found.message) });
    if (!found && JSON.stringify(env) !== JSON.stringify(inputValues(draftValues(saved))))
      run(() => save(env));
  }
  const edit = (key: string, patch: Partial<McpValueDraft>) => {
    const next = rows.map((row) => (row.key === key ? { ...row, ...patch } : row));
    setRows(next);
    return next;
  };
  const text = { type: "text", autoComplete: "off", spellCheck: false };
  return (
    <Row
      id="provider-variables"
      title={t("Environment variables")}
      mark={mark}
      description={t("Set each time this provider starts, for example an API key or a base URL.")}
      below={
        rows.length > 0 && (
          <div className="provider-variables">
            {rows.map((row, i) => {
              const number = i + 1;
              const wrong = problem?.key === row.key ? problem.message : undefined;
              const hint =
                wrong ??
                (!row.name.trim()
                  ? t("Not saved yet. Enter a name.")
                  : !isFilled(row) && t("Not saved yet. Enter a value."));
              return (
                <div key={row.key}>
                  <TextField
                    {...text}
                    size="sm"
                    code
                    aria-label={t("Environment variable name {number}", { number })}
                    aria-invalid={!!wrong}
                    placeholder="VARIABLE_NAME"
                    autoFocus={row.key === added}
                    disabled={isKept(row)}
                    value={row.name}
                    onChange={(e) => edit(row.key, { name: e.target.value })}
                    onBlur={() => publish(rows)}
                  />
                  <TextField
                    {...text}
                    size="sm"
                    code
                    type={row.sensitive ? "password" : "text"}
                    // Browsers offer saved logins for "off", but not for a new password.
                    autoComplete={row.sensitive ? "new-password" : "off"}
                    aria-label={t("Environment variable value {number}", { number })}
                    aria-invalid={!!wrong}
                    placeholder={isKept(row) ? "••••••••" : t("value")}
                    value={row.value}
                    onChange={(e) => edit(row.key, { value: e.target.value })}
                    onBlur={() => publish(rows)}
                  />
                  <Button
                    size="icon-sm"
                    variant="muted"
                    data-tip={
                      isKept(row)
                        ? t("Saved as a secret. Enter a new value to make it plain text.")
                        : row.sensitive
                          ? t("Secret. Click to make it plain text that stays visible.")
                          : t("Plain text. Click to make it a secret that is hidden once saved.")
                    }
                    aria-label={t("Mark environment variable {number} as sensitive", { number })}
                    aria-pressed={row.sensitive}
                    // A saved secret becomes plain text only once its value is typed again.
                    disabled={isKept(row)}
                    onClick={() => publish(edit(row.key, { sensitive: !row.sensitive }))}
                  >
                    {row.sensitive ? <Lock /> : <LockOpen />}
                  </Button>
                  <Button
                    size="icon-sm"
                    variant="danger"
                    data-tip
                    aria-label={t("Remove environment variable {number}", { number })}
                    onClick={() => {
                      const next = rows.filter(({ key }) => key !== row.key);
                      setRows(next);
                      publish(next);
                    }}
                  >
                    <X />
                  </Button>
                  {hint && <p role={wrong ? "alert" : undefined}>{hint}</p>}
                </div>
              );
            })}
            <p>
              {rows.some(isKept) &&
                t("To rename a saved secret or make it plain text, enter its value again.") + " "}
              {t("The agent and the commands it runs can read them all.")}
            </p>
          </div>
        )
      }
    >
      <Button
        variant="outline"
        onClick={() => {
          const row = newValue();
          setAdded(row.key);
          setRows([...rows, row]);
        }}
      >
        <Plus />
        {t("Add variable")}
      </Button>
    </Row>
  );
}
