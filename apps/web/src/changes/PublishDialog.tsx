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
  const [account, setAccount] = useState<string | null>();
  const [typed, type] = useState<string>();
  const [visibility, setVisibility] = useState<"private" | "public">("private");
  const [saving, setSaving] = useState(false);
  const [problem, setProblem] = useState("");
  const [published, setPublished] = useState("");
  const name = typed ?? (account ? account + "/" + folder : folder);

  useEffect(() => {
    let current = true;
    call("sourceControl").then(
      (found) => current && setAccount(found.account ?? null),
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
      setPublished(await ws.call("publishRepository", name.trim(), visibility));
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
            {branch} is now in {published} on GitHub.
          </p>
        </div>
        <DialogActions>
          <DialogButton onClick={close}>Close</DialogButton>
          <DialogButton
            variant="primary"
            data-initial-focus
            onClick={() => window.open("https://github.com/" + published, "_blank", "noopener")}
          >
            Open on GitHub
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
          <p>Creates a repository on GitHub, adds it as origin and pushes {branch} to it.</p>
        </div>
        <div className="pj-picker-body">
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
              options={visibilities}
              onChange={setVisibility}
            />
          </div>
          {account === null && (
            <p role="alert">Install the GitHub CLI and sign in with gh auth login first.</p>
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
