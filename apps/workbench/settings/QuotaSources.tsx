import { useEffect, useState, type FormEvent } from "react";
import { Plus, RefreshCw, Trash2 } from "lucide-react";
import type { LimitSource, LimitSourceInput, SourceLimits } from "../../../packages/protocol";
import { call } from "../api";
import { ConfirmDialog, Modal } from "../dialogs";
import { Group, Row } from "./Controls";

const kinds = {
  hub: {
    title: "Add a CLIProxyAPI hub",
    about: "Shows the limits of every Codex and Claude account the hub pools, on the Usage page.",
    url: "Hub URL",
    placeholder: "https://hub.example.com:8318",
    token: "Management key",
    add: "Add hub",
  },
  http: {
    title: "Add an HTTP quota source",
    about: "Shows the quotas a GET endpoint reports, on the Usage page.",
    url: "Endpoint URL",
    placeholder: "https://example.com/quota.json",
    token: "Bearer token (optional)",
    add: "Add source",
  },
};

function AddDialog({
  kind,
  save,
  close,
}: {
  kind: LimitSource["kind"];
  save: (source: LimitSourceInput) => Promise<void>;
  close: () => void;
}) {
  const [draft, setDraft] = useState({ url: "", token: "", label: "" });
  const [problem, setProblem] = useState("");
  const [busy, setBusy] = useState(false);
  const words = kinds[kind];
  const field = (key: keyof typeof draft, label: string, placeholder = "", type = "text") => (
    <label className="pj-picker-field">
      <span className="pj-picker-label">{label}</span>
      <input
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
    <Modal label={words.title} className="wc-confirm pj-action" dismissable={false} close={close}>
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>{words.title}</h2>
          <p>{words.about} Your key or token is kept in this computer's credential store.</p>
        </div>
        <div className="pj-picker-body">
          {field("url", words.url, words.placeholder)}
          {field("token", words.token, "", "password")}
          {field("label", "Label (optional)", "The address's host name")}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <div className="wc-confirm-actions">
          <button type="button" onClick={close}>
            Cancel
          </button>
          <button className="wc-primary" aria-disabled={busy}>
            {words.add}
          </button>
        </div>
      </form>
    </Modal>
  );
}

function state(limits?: SourceLimits) {
  if (!limits) return "Checking…";
  if ("error" in limits) return limits.error;
  const count = limits.accounts.length;
  const failed = limits.accounts.filter((account) => "error" in account).length;
  return (
    (count === 1 ? "1 account" : count + " accounts") + (failed ? `, ${failed} could not be read` : "")
  );
}

export function QuotaSources() {
  const [sources, setSources] = useState<LimitSource[]>();
  const [limits, setLimits] = useState<SourceLimits[]>();
  const [adding, add] = useState<LimitSource["kind"]>();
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
        title="Quota sources"
        action={
          !!sources?.length && (
            <button data-tip aria-label="Check quota sources" disabled={busy} onClick={check}>
              <RefreshCw className={busy ? "spin" : ""} />
            </button>
          )
        }
      >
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
            <button data-tip aria-label={"Remove " + source.label} onClick={() => remove(source)}>
              <Trash2 />
            </button>
          </Row>
        ))}
        <Row
          id="quota-add"
          title="Add a quota source"
          description="Show quotas on the Usage page that the installed CLIs don't report, from a CLIProxyAPI hub or an address of your own."
        >
          <button className="pref-action" onClick={() => add("hub")}>
            <Plus />
            Add hub…
          </button>
          <button className="pref-action" onClick={() => add("http")}>
            <Plus />
            Add HTTP source…
          </button>
        </Row>
      </Group>
      {failure && <p role="alert">{failure}</p>}
      {adding && (
        <AddDialog
          kind={adding}
          save={async (source) => {
            setSources(await call("addLimitSource", source));
            void check();
          }}
          close={() => add(undefined)}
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
