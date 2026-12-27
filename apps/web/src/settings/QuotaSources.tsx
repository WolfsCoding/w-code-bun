import { useEffect, useState, type FormEvent } from "react";
import { Pencil, Plus, RefreshCw, Trash2 } from "@w-code/icons";
import type { LimitSource, LimitSourceInput, SourceLimits } from "@w-code/contracts";
import { call } from "../app/api";
import { ConfirmDialog, DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { MenuButton } from "../ui/MenuButton";
import { TextField } from "../ui/TextField";
import { Group, Row } from "./Controls";

const wordsOf = {
  hub: () => ({
    title: "Add a CLIProxyAPI hub",
    about: "Shows the limits of every Codex and Claude account the hub pools, on the Usage page.",
    url: "Hub URL",
    placeholder: "https://hub.example.com:8318",
    token: "Management key",
    add: "Add hub",
    edit: "Edit CLIProxyAPI hub",
  }),
  http: () => ({
    title: "Add an HTTP quota source",
    about: "Shows the quotas a GET endpoint reports, on the Usage page.",
    url: "Endpoint URL",
    placeholder: "https://example.com/quota.json",
    token: "Bearer token (optional)",
    add: "Add source",
    edit: "Edit HTTP quota source",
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
          <p>{words.about} Your key or token is kept in this computer's credential store.</p>
        </div>
        <div className="pj-picker-body">
          {field("url", words.url, words.placeholder)}
          {field(
            "token",
            words.token,
            source?.token ? "Leave empty to keep the saved one" : "",
            "password",
          )}
          {field("label", "Label (optional)", "The address's host name")}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <DialogActions>
          <DialogButton onClick={close}>Cancel</DialogButton>
          <DialogButton type="submit" variant="primary" aria-disabled={busy}>
            {source ? "Save source" : words.add}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}

function state(limits?: SourceLimits) {
  if (!limits) return "Checking…";
  if ("error" in limits) return limits.error;
  const failed = limits.accounts.filter((account) => "error" in account).length;
  return (
    `${limits.accounts.length} account${limits.accounts.length === 1 ? "" : "s"}` +
    (failed ? ", " + `${failed} could not be read` : "")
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
        title="Usage sources"
        description="Other places to read subscription limits from. They show in Usage → Limits."
        action={
          <div className="provider-tools">
            {!!sources?.length && (
              <button data-tip aria-label="Check quota sources" disabled={busy} onClick={check}>
                <RefreshCw className={busy ? "spin" : ""} />
              </button>
            )}
            <MenuButton
              size="xs"
              variant="outline"
              id="pref-quota-add"
              label="Add source"
              items={[
                { label: "CLIProxyAPI hub", action: () => edit({ kind: "hub" }) },
                { label: "HTTP source", action: () => edit({ kind: "http" }) },
              ]}
            >
              <Plus />
              Add source
            </MenuButton>
          </div>
        }
      >
        {sources?.length === 0 && <Row id="quota-empty" title="No usage sources yet" />}
        {sources?.map((source) => (
          <Row
            key={source.id}
            id={"quota-" + source.id}
            title={source.label}
            description={
              (source.kind === "hub" ? "CLIProxyAPI hub" : "HTTP source") +
              " · " +
              state(limits?.find((item) => item.id === source.id))
            }
          >
            <button
              data-tip
              aria-label={`Edit ${source.label}`}
              onClick={() => edit({ kind: source.kind, source })}
            >
              <Pencil />
            </button>
            <button data-tip aria-label={`Remove ${source.label}`} onClick={() => remove(source)}>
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
            title: `Remove ${removing.label}?`,
            description: removing.token
              ? "The Usage page stops asking it, and its saved token is deleted."
              : "The Usage page stops asking it.",
            confirmLabel: "Remove source",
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
