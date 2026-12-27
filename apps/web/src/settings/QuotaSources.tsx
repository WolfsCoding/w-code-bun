import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "@w-code/icons";
import type { LimitSource, LimitSourceInput, SourceLimits } from "@w-code/contracts";
import { call } from "../app/api";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { MenuButton } from "../ui/MenuButton";
import { TextField } from "../ui/TextField";
import { counted, t } from "../i18n";
import { Group, Row } from "./Controls";

const wordsOf = {
  hub: () => ({
    title: t("Add a CLIProxyAPI hub"),
    about: t("Shows the limits of every Codex and Claude account the hub pools, on the Usage page."),
    url: t("Hub URL"),
    placeholder: "https://hub.example.com:8318",
    token: t("Management key"),
    add: t("Add hub"),
    edit: t("Edit CLIProxyAPI hub"),
  }),
  http: () => ({
    title: t("Add an HTTP quota source"),
    about: t("Shows the quotas a GET endpoint reports, on the Usage page."),
    url: t("Endpoint URL"),
    placeholder: "https://example.com/quota.json",
    token: t("Bearer token (optional)"),
    add: t("Add source"),
    edit: t("Edit HTTP quota source"),
  }),
};
type Editing = { kind: LimitSource["kind"]; source?: LimitSource };

function SourceDialog({
  kind,
  source,
  save,
  close,
}: Editing & {
  save: (input: LimitSourceInput) => Promise<void>;
  close: () => void;
}) {
  const [draft, setDraft] = useState({
    url: source?.url ?? "",
    token: "",
    label: source?.label ?? "",
  });
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const words = wordsOf[kind]();
  const title = source ? words.edit : words.title;
  const field = (key: keyof typeof draft, label: string, placeholder = "", type = "text") => (
    <label className="pj-picker-field">
      <span className="pj-picker-label">{label}</span>
      <TextField
        type={type}
        data-initial-focus={key === "url" ? true : undefined}
        autoComplete="off"
        spellCheck={false}
        maxLength={key === "label" ? 80 : 2000}
        placeholder={placeholder}
        value={draft[key]}
        onChange={(e) => {
          setProblem("");
          setDraft({ ...draft, [key]: e.target.value });
        }}
      />
    </label>
  );
  async function submit(e: FormEvent) {
    e.preventDefault();
    if (busy) return;
    setBusy(true);
    try {
      await save({ kind, ...draft, token: draft.token.trim() });
      close();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
      setBusy(false);
    }
  }
  return (
    <Modal label={title} className="wc-confirm pj-action" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{title}</h2>
          <p>
            {words.about} {t("Your key or token is kept in this computer's credential store.")}
          </p>
        </div>
        <div className="pj-picker-body">
          {field("url", words.url, words.placeholder)}
          {field(
            "token",
            words.token,
            source?.token ? t("Leave empty to keep the saved one") : "",
            "password",
          )}
          {field("label", t("Label (optional)"), t("The address's host name"))}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <DialogActions>
          <DialogButton onClick={close}>{t("Cancel")}</DialogButton>
          <DialogButton type="submit" variant="primary" aria-disabled={busy}>
            {source ? t("Save source") : words.add}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}

function state(limits?: SourceLimits) {
  if (!limits) return t("Checking…");
  if ("error" in limits) return limits.error;
  const failed = limits.accounts.filter((account) => "error" in account).length;
  return (
    counted(limits.accounts.length, "{count} account", "{count} accounts") +
    (failed ? ", " + t("{count} could not be read", { count: failed }) : "")
  );
}

export function QuotaSources() {
  const [sources, setSources] = useState<LimitSource[]>();
  const [limits, setLimits] = useState<SourceLimits[]>();
  const [editing, edit] = useState<Editing>();
  const [removing, remove] = useState<LimitSource>();
  const [failure, setFailure] = useState("");
  const [busy, setBusy] = useState(false);
  async function check() {
    setBusy(true);
    setFailure("");
    try {
      setLimits(await call("sourceLimits", true));
    } catch (error) {
      setFailure(String(error));
    } finally {
      setBusy(false);
    }
  }
  useEffect(() => {
    let active = true;
    Promise.all([call("limitSources"), call("sourceLimits")])
      .then(([sources, limits]) => {
        if (!active) return;
        setSources(sources);
        setLimits(limits);
      })
      .catch((error: Error) => active && setFailure(error.message));
    return () => {
      active = false;
    };
  }, []);
  return (
    <>
      <Group
        title={t("Usage sources")}
        description={t("Other places to read subscription limits from. They show in Usage → Limits.")}
        action={
          <div className="provider-tools">
            {!!sources?.length && (
              <button data-tip aria-label={t("Check quota sources")} disabled={busy} onClick={check}>
                <RefreshCw className={busy ? "spin" : ""} />
              </button>
            )}
            <MenuButton
              size="xs"
              variant="outline"
              id="pref-quota-add"
              label={t("Add source")}
              items={[
                { label: t("CLIProxyAPI hub"), action: () => edit({ kind: "hub" }) },
                { label: t("HTTP source"), action: () => edit({ kind: "http" }) },
              ]}
            >
              <Plus />
              {t("Add source")}
            </MenuButton>
          </div>
        }
      >
        {sources?.length === 0 && <Row id="quota-empty" title={t("No usage sources yet")} />}
        {sources?.map((source) => (
          <Row
            key={source.id}
            id={"quota-" + source.id}
            title={source.label}
            description={
              (source.kind === "hub" ? t("CLIProxyAPI hub") : t("HTTP source")) +
              " · " +
              state(limits?.find((item) => item.id === source.id))
            }
          >
            <button
              data-tip
              aria-label={t("Edit {name}", { name: source.label })}
              onClick={() => edit({ kind: source.kind, source })}
            >
              <Pencil />
            </button>
            <button
              data-tip
              aria-label={t("Remove {name}", { name: source.label })}
              onClick={() => remove(source)}
            >
              <Trash2 />
            </button>
          </Row>
        ))}
      </Group>
      {failure && <p role="alert">{failure}</p>}
      {editing && (
        <SourceDialog
          {...editing}
          save={async (input) => {
            setSources(await call("saveLimitSource", input, editing.source?.id));
            void check();
          }}
          close={() => edit(undefined)}
        />
      )}
      {removing && (
        <ConfirmDialog
          dialog={{
            title: t("Remove {name}?", { name: removing.label }),
            description: removing.token
              ? t("The Usage page stops asking it, and its saved token is deleted.")
              : t("The Usage page stops asking it."),
            confirmLabel: t("Remove source"),
            destructive: true,
            onConfirm: async () => {
              setSources(await call("removeLimitSource", removing.id));
              void check();
            },
          }}
          close={() => remove(undefined)}
        />
      )}
    </>
  );
}
