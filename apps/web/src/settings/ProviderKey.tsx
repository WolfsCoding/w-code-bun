import { useState } from "react";
import { X } from "@w-code/icons";
import type { Account, AccountInput } from "@w-code/agents/accounts";
import { t } from "../i18n";
import { Button } from "../ui/Button";
import { useSaveMark } from "../ui/SaveMark";
import { TextField } from "../ui/TextField";
import { Row } from "./Controls";

export function signInVariable(account: Account) {
  if (account.provider === "kiro") return "KIRO_API_KEY";
  if (account.provider === "grok") return "XAI_API_KEY";
  if (account.registry && ["github-copilot-cli", "github-copilot", "copilot"].includes(account.registry))
    return "COPILOT_GITHUB_TOKEN";
  if (account.registry === "cursor" || account.registry === "cursor-agent") return "CURSOR_API_KEY";
}

export function ProviderKey({
  account,
  variable,
  change,
}: {
  account: Account;
  variable: string;
  change: (patch: Partial<AccountInput>) => Promise<void>;
}) {
  const { mark, save } = useSaveMark();
  const [open, setOpen] = useState(false);
  const [draft, setDraft] = useState("");
  const saved = account.env.find((item) => item.name === variable);
  const token = variable === "COPILOT_GITHUB_TOKEN";
  const label = token ? t("GitHub token") : t("API key");
  const invalid = !!draft && draft.trim().length < 8;
  function submit(remove = false) {
    if (!remove && (invalid || !draft.trim())) return;
    if (remove && !saved) {
      setOpen(false);
      setDraft("");
      return;
    }
    const env: AccountInput["env"] = account.env.filter((item) => item.name !== variable);
    if (!remove) env.push({ name: variable, set: draft.trim() });
    save(async () => {
      await change({ env });
      setDraft("");
      setOpen(false);
    });
  }
  return (
    <Row
      id="provider-key"
      title={label}
      mark={mark}
      description={
        invalid ? (
          <span role="alert">{t("A secret needs at least 8 characters.")}</span>
        ) : account.provider === "kiro" ? (
          t("Needs Kiro Pro or higher.")
        ) : (
          variable
        )
      }
    >
      {open || saved ? (
        <>
          <TextField
            size="sm"
            type="password"
            autoComplete="new-password"
            spellCheck={false}
            aria-label={label}
            aria-invalid={invalid}
            value={draft}
            autoFocus={open && !saved}
            placeholder={saved ? "••••••••" : token ? t("Paste token") : t("Paste API key")}
            onChange={(e) => setDraft(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          {draft && (
            <Button size="xs" disabled={invalid} onClick={() => submit()}>
              {t("Save")}
            </Button>
          )}
          <Button
            size="icon-sm"
            variant="muted"
            data-tip
            aria-label={saved ? t("Remove {label}", { label }) : t("Cancel")}
            onClick={() => submit(true)}
          >
            <X />
          </Button>
        </>
      ) : (
        <Button variant="outline" onClick={() => setOpen(true)}>
          {token ? t("Use GitHub token") : t("Use API key")}
        </Button>
      )}
    </Row>
  );
}
