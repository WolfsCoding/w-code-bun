import {
  hostLabel,
  offeredHosts,
  hostOf,
  repositoryAddress,
  type ForgeAccount,
} from "@w-code/forges/services";
import { usePreferences } from "../settings/context";
// Follows the publish dialog in T3 Code's GitActionsControl.tsx.
import { useEffect, useState, type FormEvent } from "react";
import { CloudUpload } from "@w-code/icons";
import { call } from "../app/api";
import { useWorkspace } from "../app/workspace";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { TextField } from "../ui/TextField";

const visibilities = [
  ["private", "Private, for people you invite"],
  ["public", "Public, for anyone on the web"],
] as const;

/** Creates a GitHub repository for a checkout that has no origin, and pushes the branch to it. */
export function PublishDialog({
  branch,
  refresh,
  close,
}: {
  branch: string;
  refresh: () => Promise<void>;
  close: () => void;
}) {
  const ws = useWorkspace();
  const folder = ws.root
    .split(/[\\/]/)
    .at(-1)!
    .replace(/[^\w.-]+/g, "-");
  const offered = offeredHosts(usePreferences().offeredSourceControlProviders);
  const [accounts, setAccounts] = useState<ForgeAccount[]>([]);
  const [github, setAccount] = useState<string | null>();
  const [origin, setOrigin] = useState<string>();
  const [picked, pick] = useState<string>();
  const providers = offered.flatMap<{
    id: string;
    kind: (typeof offered)[number];
    login?: string | null;
    site: string;
  }>((kind) =>
    kind === "github" || kind === "origin"
      ? [
          {
            id: kind,
            kind,
            site: kind === "github" ? "https://github.com" : "https://origin.cursor.com",
            login: kind === "github" ? github : origin,
          },
        ]
      : accounts.filter((a) => a.service === kind).map((a) => ({ ...a, kind })),
  );
  const provider =
    providers.find((p) => p.id === picked) ?? providers.find((p) => p.login) ?? providers[0];
  const label = provider ? hostLabel(provider.kind) : "";
  const account = provider?.login;
  const needsOwner = provider && ["origin", "bitbucket", "bitbucketdc", "azure"].includes(provider.kind);
  const [typed, type] = useState<string>();
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [published, setPublished] = useState("");
  const name = typed ?? (account && !needsOwner ? account + "/" + folder : folder);

  useEffect(() => {
    let current = true;
    call("forgeAccounts").then(
      (list) => current && setAccounts(list),
      () => {},
    );
    call("sourceControl").then(
      (found) => {
        if (current) {
          setAccount(found.account ?? null);
          setOrigin(found.origin?.account);
        }
      },
      () => current && setAccount(null),
    );
    return () => {
      current = false;
    };
  }, []);

  async function submit(e: FormEvent) {
    e.preventDefault();
    if (saving || !account || !name.trim()) return;
    setSaving(true);
    setProblem("");
    try {
      setPublished(await ws.call("publishRepository", name.trim(), visibility, provider.id));
    } catch (error) {
      setProblem(error instanceof Error ? error.message : String(error));
    } finally {
      setSaving(false);
      void refresh();
    }
  }
  if (published)
    return (
      <Modal label="Repository published" className="wc-confirm" close={close}>
        <div className="wc-confirm-copy">
          <h2>Repository published</h2>
          <p>
            {branch} is now in {published} on {label}.
          </p>
        </div>
        <DialogActions>
          <DialogButton onClick={close}>Close</DialogButton>
          <DialogButton
            variant="primary"
            data-initial-focus
            onClick={() =>
              window.open(
                repositoryAddress(provider.kind, provider.site, published).url,
                "_blank",
                "noopener",
              )
            }
          >
            Open on {label}
          </DialogButton>
        </DialogActions>
      </Modal>
    );
  return (
    <Modal
      label="Publish repository"
      className="wc-confirm pj-action st-dialog changes-pull-dialog"
      dismissable={false}
      close={() => !saving && close()}
    >
      <form onSubmit={submit}>
        <div className="wc-confirm-copy">
          <h2>Publish repository</h2>
          {provider ? (
            <p>
              Creates a repository on {label}, adds it as origin and pushes {branch} to it.{" "}
              {provider.kind === "azure"
                ? "Visibility is inherited from the project."
                : provider.kind === "origin"
                  ? "It is briefly visible to the team before being made private."
                  : null}
            </p>
          ) : (
            <p>Offer a provider in Source control & issues first.</p>
          )}
        </div>
        <div className="pj-picker-body">
          {providers.length > 1 && (
            <Select
              label="Source control provider"
              value={provider.id}
              options={providers.map((p) => [p.id, hostLabel(p.kind) + " · " + hostOf(p.site)] as const)}
              onChange={(id) => {
                pick(id);
                type(undefined);
                setVisibility("private");
                setProblem("");
              }}
            />
          )}
          <label className="st-field">
            <span className="pj-picker-label">Repository</span>
            <TextField
              autoFocus
              spellCheck={false}
              placeholder="owner/name"
              value={name}
              onChange={(e) => type(e.target.value)}
            />
          </label>
          <div className="st-field">
            <span className="pj-picker-label">Visibility</span>
            <Select
              label="Visibility"
              value={visibility}
              disabled={provider?.kind === "origin" || provider?.kind === "azure"}
              options={visibilities}
              onChange={setVisibility}
            />
          </div>
          {provider && !account && github !== undefined && (
            <p role="alert">Sign in to {label} in Source control & issues first.</p>
          )}
          {problem && <p role="alert">{problem}</p>}
        </div>
        <DialogActions busy={saving}>
          <DialogButton disabled={saving} onClick={close}>
            Cancel
          </DialogButton>
          <DialogButton type="submit" variant="primary" disabled={saving || !account || !name.trim()}>
            <CloudUpload />
            {saving ? "Publishing…" : "Publish"}
          </DialogButton>
        </DialogActions>
      </form>
    </Modal>
  );
}
