import { createElement, useEffect, useId, useState } from "react";
import type { ProjectAction } from "../../../packages/protocol";
import { configFile, type ProjectConfig } from "../../../packages/protocol/project";
import { call } from "../app/api";
import { Modal } from "../ui/dialogs";
import { Group } from "../settings/Controls";
import { actionGlyphs } from "./ActionButtons";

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
      <div className="wc-confirm-actions" aria-busy={busy}>
        <button type="button" data-initial-focus onClick={() => !busy && close(false)}>
          Not Now
        </button>
        <button type="button" className="wc-primary" disabled={busy || !!error} onClick={allow}>
          {running ? "Allow and Run" : "Allow"}
        </button>
      </div>
    </Modal>
  );
}

const threadStarts = { checkout: "Current checkout", worktree: "New worktree" };
const submodules = { none: "Skip", "top-level": "Top level only", recursive: "Recursive" };
/** What a `w.json` sets besides actions, as a title and a value. */
function sharedValues({ icon, sparsePatterns, settings = {} }: ProjectConfig) {
  const { threadStart, worktreeSubmodules } = settings;
  return [
    ["Icon", icon],
    ["New threads start in", threadStart && threadStarts[threadStart]],
    ["Submodules in new worktrees", worktreeSubmodules && submodules[worktreeSubmodules]],
    ["Sparse checkout patterns", sparsePatterns],
  ].filter(([, value]) => value);
}

/** What the project's `w.json` shares, in its settings. */
export function SharedActions({ project, own }: { project: string; own: ProjectAction[] }) {
  const [config, setConfig] = useState<ProjectConfig>();
  const [error, setError] = useState("");
  const [asking, ask] = useState<ProjectAction[]>();
  const load = () =>
    call("projectConfig", project).then(setConfig, (reason) => setError(message(reason)));
  useEffect(() => {
    void load();
    window.addEventListener("focus", load);
    return () => window.removeEventListener("focus", load);
  }, [project]);
  const problem = error || config?.problem;
  const values = config ? sharedValues(config) : [];
  if (!problem && !config?.actions.length && !values.length) return null;
  const waiting = config?.actions.filter((action) => !action.allowed) ?? [];
  return (
    <Group title={"Shared in " + configFile}>
      {problem && (
        <p role="alert" className="pref-row">
          {problem}
        </p>
      )}
      {values.map(([title, value]) => (
        <div key={title} className="pref-row">
          <h3>{title}</h3>
          <span className="pref-unit">{value}</span>
        </div>
      ))}
      {config?.actions.map((action) => {
        const replaced = own.some((item) => item.name === action.name);
        return (
          <div key={action.id} className="pref-row">
            <div className="pj-row">
              {createElement(actionGlyphs[action.icon])}
              <div>
                <h3>{action.name}</h3>
                <p>
                  <code>{action.command}</code>
                </p>
                {(replaced ? ["Your action with this name replaces it"] : actionHints(action)).map(
                  (hint) => (
                    <p key={hint}>{hint}</p>
                  ),
                )}
              </div>
            </div>
            <div className="pref-control">
              {action.allowed ? (
                <button
                  className="pref-action"
                  aria-label={"Stop allowing " + action.name}
                  onClick={() =>
                    void call("refuseAction", project, action.name).then(load, (reason) =>
                      setError(message(reason)),
                    )
                  }
                >
                  Stop allowing
                </button>
              ) : (
                <button
                  className="pref-action"
                  aria-label={"Review " + action.name}
                  onClick={() => ask([action])}
                >
                  Review…
                </button>
              )}
            </div>
          </div>
        );
      })}
      {waiting.length > 1 && (
        <div className="pref-row">
          <p>{waiting.length} actions are not allowed on this computer yet.</p>
          <button className="pref-action" onClick={() => ask(waiting)}>
            Review all…
          </button>
        </div>
      )}
      {asking && (
        <AllowActions
          project={project}
          actions={asking}
          close={() => {
            ask(undefined);
            void load();
          }}
        />
      )}
    </Group>
  );
}
