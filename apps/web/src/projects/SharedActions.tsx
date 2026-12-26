import { useId, useState } from "react";
import type { Project, ProjectAction } from "@w-code/contracts";
import { configFile } from "@w-code/contracts/project";
import { call } from "../app/api";
import { rich, t } from "../i18n";
import { DialogActions, DialogButton, Modal } from "../ui/dialogs";
import { Group } from "../settings/Controls";
import { useProjectConfig } from "./useProjectConfigs";

const message = (error: unknown) => (error instanceof Error ? error.message : String(error));

/** What an action does beyond running when it is picked. */
export function actionHints(action: ProjectAction) {
  const { runOnWorktreeCreate, async, runOnSettle, stopOnSettle, previewUrl, autoOpenPreview } = action;
  return [
    runOnWorktreeCreate &&
      "Runs in every new worktree" + (async === false ? " and holds messages until it succeeds" : ""),
    runOnSettle && "Runs when the last thread in a worktree settles",
    stopOnSettle && "Stops when its thread settles",
    previewUrl && (autoOpenPreview ? "Opens " : "Offers to open ") + previewUrl,
  ].filter((hint) => typeof hint === "string");
}

/** Asks before commands from the repository run for the first time, and after every change. */
export function AllowActions({
  project,
  actions,
  running,
  close,
}: {
  project: string;
  actions: ProjectAction[];
  /** Whether they run right after they are allowed. */
  running?: boolean;
  /** Called with whether the actions are allowed now. */
  close: (allowed: boolean) => void;
}) {
  const description = useId();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState("");
  const several = actions.length > 1;
  async function allow() {
    setBusy(true);
    try {
      await call("allowActions", project, actions);
      close(true);
    } catch (e) {
      setError(message(e));
      setBusy(false);
    }
  }
  const title = several
    ? "Allow commands from this repository?"
    : "Allow a command from this repository?";
  return (
    <Modal
      alert
      label={title}
      descriptionId={description}
      className="wc-confirm pj-allow"
      close={() => !busy && close(false)}
    >
      <div className="wc-confirm-copy">
        <h2>{title}</h2>
        <p id={description}>
          {several ? "They come" : "It comes"} from {configFile} and {several ? "run" : "runs"} with your
          account. Anyone who can change the repository can change {several ? "them" : "it"}, so you are
          asked again after a change here. Files that a command starts are not checked.
        </p>
        <ul className="pj-allow-list scroll">
          {actions.map((action) => (
            <li key={action.id}>
              <strong>{action.name}</strong>
              <code>{action.command}</code>
              {actionHints(action).map((hint) => (
                <small key={hint}>{hint}</small>
              ))}
            </li>
          ))}
        </ul>
        {error && <p role="alert">{error}</p>}
      </div>
      <DialogActions busy={busy}>
        <DialogButton data-initial-focus onClick={() => !busy && close(false)}>
          Not Now
        </DialogButton>
        <DialogButton variant="primary" disabled={busy || !!error} onClick={allow}>
          {running ? "Allow and Run" : "Allow"}
        </DialogButton>
      </DialogActions>
    </Modal>
  );
}

type Props = {
  project: Project;
  own: ProjectAction[];
  /** Names the checkout, where the settings are for several. */
  showRoot: boolean;
};
/**
 * The commands of the project's `w.json` and which of them are approved. It follows T3 Code's
 * ProjectWorktreeLayoutSettings, whose commands need the same approval.
 */
export function SharedActions({ project, own, showRoot }: Props) {
  const { id, root } = project;
  const { config, load } = useProjectConfig(id);
  const [saving, setSaving] = useState(false);
  const [error, setError] = useState("");
  if (!config?.actions.length) return null;
  // Approving sends the text on screen, so a file that changed since is not approved unseen.
  async function save(action: ProjectAction) {
    setSaving(true);
    setError("");
    try {
      await (action.allowed
        ? call("refuseAction", id, action.name)
        : call("allowActions", id, [action]));
    } catch (reason) {
      setError(message(reason));
    }
    await load();
    setSaving(false);
  }
  return (
    <Group title={t("Shared in {file}", { file: configFile })}>
      <div className="pref-row pj-line">
        <p>
          {rich(
            "This project’s {file} shares these commands. They run on this computer with your permissions, and only as approved here: a command whose text changes needs approval again.",
            { file: <code>{configFile}</code> },
          )}
          {showRoot && <span className="pj-place clip">{root}</span>}
        </p>
      </div>
      {config.actions.map((action) => {
        const { name, command, allowed } = action;
        const replaced = own.some((item) => item.name === name);
        const hints = replaced ? ["Your action with this name replaces it"] : actionHints(action);
        return (
          <div key={action.id} className="pref-row pref-tall">
            <div>
              <h3>
                <span className="clip">{name}</span>
                <small className="pj-tag" data-tone={allowed ? "positive" : "warning"}>
                  {allowed ? t("Approved") : t("Needs approval")}
                </small>
              </h3>
              {hints.length > 0 && <p>{hints.join(" · ")}</p>}
            </div>
            <div className="pref-control">
              <button
                className={allowed ? "pj-quiet" : "pref-action"}
                disabled={saving}
                aria-label={
                  allowed ? t("Revoke approval of {name}", { name }) : t("Approve {name}", { name })
                }
                onClick={() => void save(action)}
              >
                {allowed ? t("Revoke") : t("Approve")}
              </button>
            </div>
            <pre className="pj-command-text">{command}</pre>
          </div>
        );
      })}
      {error && (
        <p role="alert" className="pref-row">
          {error}
        </p>
      )}
    </Group>
  );
}
