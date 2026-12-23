import { useEffect, useState } from "react";
import {
  Archive,
  ArchiveRestore,
  ChevronRight,
  PanelTop,
  RefreshCw,
  Search,
  Trash2,
} from "lucide-react";
import { version } from "../../../package.json";
import { resolvePreferences } from "../../../packages/preferences";
import type { Info, Project, SourceControlStatus, State, Thread } from "../../../packages/protocol";
import codeOss from "../../../licenses/code-oss.txt" with { type: "text" };
import codicons from "../../../licenses/codicons.txt" with { type: "text" };
import inter from "../../../licenses/inter.txt" with { type: "text" };
import t3code from "../../../licenses/t3code.txt" with { type: "text" };
import xterm from "../../../licenses/xterm.txt" with { type: "text" };
import xtermFit from "../../../licenses/xterm-fit.txt" with { type: "text" };
import { call, callIn } from "../api";
import { ConfirmDialog } from "../dialogs";
import { dateTime } from "../time";
import type { ProjectActions } from "../workspace";
import { Advanced, FieldControl, Group, ModelInput, Row, Switch, type ControlProps } from "./Controls";
import { Forges } from "./Forges";
import { applies, background, folderRows, healthCheck, type Page } from "./catalog";

const licenses = {
  "Code - OSS": codeOss,
  Codicons: codicons,
  Inter: inter,
  "T3 Code": t3code,
  "xterm.js": xterm,
  "xterm.js fit addon": xtermFit,
};

function SourceControl() {
  const [status, setStatus] = useState<SourceControlStatus>();
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!busy) return;
    let active = true;
    call("sourceControl")
      .then((next) => {
        if (!active) return;
        setStatus(next);
        setError("");
      })
      .catch((e) => active && setError(String(e)))
      .finally(() => active && setBusy(false));
    return () => {
      active = false;
    };
  }, [busy]);
  const wait = error ? "Unavailable" : "Checking…";
  const rescan = (
    <button
      data-tip
      aria-label="Rescan Git and hosting integrations"
      disabled={busy}
      onClick={() => setBusy(true)}
    >
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  const found = (text?: string) => <span className={text ? "pref-found" : ""}>{text}</span>;
  return (
    <>
      <Group title="Version Control" action={rescan}>
        <Row
          id="git"
          title="Git"
          description={
            status
              ? status.git
                ? found("Version " + status.git)
                : "Not found. Install Git to use source control and worktrees."
              : wait
          }
        />
      </Group>
      <Group title="Source control providers">
        <Row
          id="github"
          title="GitHub"
          description={
            !status
              ? wait
              : !status.gh
                ? "GitHub CLI not found. Install gh, then run gh auth login."
                : status.account
                  ? found(`Signed in as ${status.account} · gh ${status.gh}`)
                  : `gh ${status.gh} is not signed in. Run gh auth login in a terminal.`
          }
        />
        <Forges group="code" />
        <Row
          id="cursor-origin"
          title="Cursor Origin"
          description={
            !status
              ? wait
              : !status.origin
                ? "Origin CLI not found. Install origin, then run origin auth login."
                : status.origin.account
                  ? found("Signed in as " + status.origin.account)
                  : "The Origin CLI is not signed in. Run origin auth login in a terminal."
          }
        />
      </Group>
      <Group title="Issue trackers">
        <Forges group="issues" />
      </Group>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Licenses() {
  return (
    <Row
      id="licenses"
      title="Open source licenses"
      description="Notices for dependencies and assets used by W Code."
      below={
        <div className="pref-licenses">
          {Object.entries(licenses).map(([name, text]) => (
            <details key={name}>
              <summary>
                <ChevronRight />
                {name}
              </summary>
              <pre>{text}</pre>
            </details>
          ))}
        </div>
      }
    />
  );
}

type ArchiveProps = {
  state: State;
  projects: Project[];
  format: Parameters<typeof dateTime>[1];
  ask: boolean;
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
  report: (error: unknown) => void;
};
function ArchivedThreads({ state, projects, format, ask, restore, remove, report }: ArchiveProps) {
  const names = new Map(projects.map((project) => [project.id, project.name]));
  const [query, search] = useState("");
  const [deleting, confirm] = useState<Thread>();
  const archived = state.threads
    .filter((t) => t.archivedAt)
    .sort((a, b) => b.archivedAt! - a.archivedAt!);
  const matches = archived.filter((t) => t.title.toLowerCase().includes(query.trim().toLowerCase()));
  const drop = (thread: Thread) => void remove(thread.id).catch(report);
  return (
    <section id="pref-archive" tabIndex={-1}>
      <h2 className="pref-hidden">Archived threads</h2>
      {!archived.length ? (
        <div className="pref-group pref-empty">
          <Archive />
          <h3>No archived threads</h3>
          <p>Threads you archive stay here and can be restored at any time.</p>
        </div>
      ) : (
        <>
          <div className="pref-search pref-filter">
            <Search />
            <input
              placeholder="Search archived threads"
              aria-label="Search archived threads"
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {matches.length ? (
            <div className="pref-group">
              {matches.map((t) => (
                <Row
                  key={t.id}
                  id={t.id}
                  title={t.title}
                  description={
                    (names.has(t.project) ? names.get(t.project) + " · " : "") +
                    "Archived " +
                    dateTime(t.archivedAt!, format) +
                    (t.createdAt ? " · Created " + dateTime(t.createdAt, format) : "")
                  }
                >
                  <button
                    data-tip="Restore"
                    aria-label={"Restore " + t.title}
                    onClick={() => restore(t.id)}
                  >
                    <ArchiveRestore />
                  </button>
                  <button
                    data-tip="Delete"
                    aria-label={"Delete " + t.title}
                    onClick={() => (ask ? confirm(t) : drop(t))}
                  >
                    <Trash2 />
                  </button>
                </Row>
              ))}
            </div>
          ) : (
            <p>No archived threads match your search.</p>
          )}
        </>
      )}
      {deleting && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: "Delete thread?",
            description: `“${deleting.title}” and its turn history will be removed. This cannot be undone.`,
            confirmLabel: "Delete",
            destructive: true,
            onConfirm: () => drop(deleting),
          }}
        />
      )}
    </section>
  );
}

type Props = ControlProps & {
  page: Page;
  info: Info;
  /** The project whose overrides the scoped pages edit. */
  project?: Project;
  projects: ProjectActions;
  state: State;
  /** The setting a search result asked for. */
  target?: string;
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
  setFolders: (folders: boolean) => void;
  detected: (providers: Info["providers"]) => void;
  go: (page: Page) => void;
};
export function LocalPages(props: Props) {
  const {
    controller,
    scope,
    page,
    info,
    project,
    projects,
    state,
    target,
    restore,
    remove,
    detected,
    go,
  } = props;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const { stored, write } = controller;
  const prefs = resolvePreferences(stored, scope);
  async function check() {
    setBusy(true);
    try {
      detected(await call("checkProviders"));
      setMessage("Provider status refreshed.");
    } catch (error) {
      setMessage(String(error));
    } finally {
      setBusy(false);
    }
  }
  function frontend(change: () => Promise<boolean>) {
    setMessage("");
    change().catch((error) => setMessage(String(error)));
  }
  const refresh = (
    <button data-tip aria-label="Refresh provider status" disabled={busy} onClick={check}>
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  const providers = (["codex", "claude"] as const).map((provider) => {
    const title = provider === "codex" ? "Codex" : "Claude Code";
    const id = provider === "codex" ? "codexModel" : "claudeModel";
    const value = prefs[id];
    const found = info.providers[provider];
    const changed = scope === "project" ? Object.hasOwn(stored.project, id) : !!value;
    return (
      <div key={provider} className="pref-provider">
        <img className="provider" alt="" src={"/" + provider + ".svg"} />
        <Row
          id={id}
          title={title}
          description={
            <span className={found ? "pref-found" : ""}>{found ? "CLI detected" : "CLI not found"}</span>
          }
          reset={
            changed && page === "Providers"
              ? () => write(scope, { [id]: scope === "project" ? null : "" })
              : undefined
          }
        >
          {page === "Providers" && (
            <ModelInput
              title={title}
              value={value}
              provider={provider}
              save={(model) => write(scope, { [id]: model })}
            />
          )}
        </Row>
      </div>
    );
  });
  const context = { desktop: info.desktop, mac: false, scope, preferences: prefs };
  const folders = !!state.threadbar?.folders;
  return (
    <>
      {page === "General" && info.desktop && (info.frontend || project) && (
        <Group title="Desktop">
          {info.frontend && (
            <Row
              id="frontend"
              title="Custom frontend"
              description={
                info.frontend.saved
                  ? (info.frontend.active ? "This window shows " : "Not available at the last start: ") +
                    info.frontend.saved
                  : "Replace this workbench with a trusted build folder, such as the dist folder of your own W Code Bun checkout. Your projects, threads and running agents stay."
              }
              reset={info.frontend.saved ? () => frontend(() => call("restoreFrontend")) : undefined}
            >
              <button className="pref-action" onClick={() => frontend(() => call("useFrontend"))}>
                <PanelTop />
                Use custom frontend…
              </button>
            </Row>
          )}
          {project && (
            <Row
              id="frontend-window"
              title="Separate frontend window"
              description={
                "Open a trusted build folder in a window of its own, with its own threads and settings. It will have access to " +
                project.name +
                " and your agents."
              }
            >
              <button
                className="pref-action"
                onClick={() => frontend(() => callIn(project.root, "openFrontend"))}
              >
                <PanelTop />
                Open in new window…
              </button>
            </Row>
          )}
        </Group>
      )}
      {page === "Providers" && (
        <Group title="Providers" action={refresh}>
          {providers}
          <Row
            id="models"
            title="Default models"
            description="Enter a model ID above or leave the field empty to use the current model or CLI default. Each agent uses your local CLI sign-in."
          >
            <button className="pref-action" onClick={() => go("Threads")}>
              Thread settings
            </button>
          </Row>
          {applies(healthCheck, context) && (
            <Advanced open={target === healthCheck.id}>
              <FieldControl field={healthCheck} controller={controller} scope={scope} />
            </Advanced>
          )}
        </Group>
      )}
      {page === "Source control & issues" && scope === "device" && <SourceControl />}
      {page === "Environments" && (
        <Group title="Environments">
          <Row
            id="local"
            title="Local"
            description={info.desktop ? "Desktop workspace" : "Local web workspace"}
          >
            <button className="pref-action" onClick={() => go("Providers")}>
              Manage providers
            </button>
          </Row>
        </Group>
      )}
      {page === "Maintenance" && (
        <>
          <Group title="Background activity">
            {background.map((field) => (
              <FieldControl key={field.id} field={field} controller={controller} scope={scope} />
            ))}
          </Group>
          <section id="pref-diagnostics" tabIndex={-1}>
            <Group title="Diagnostics" action={refresh}>
              {providers}
              <Row id="storage" title="Workspace storage" description="Local SQLite profile">
                {state.threads.length} threads
              </Row>
            </Group>
          </section>
        </>
      )}
      {page === "Labs" && (
        <Group title="Sidebar">
          <Row
            id="folders"
            title="Boring sidebar"
            description="Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders. Applies to this project."
            reset={folders ? () => props.setFolders(false) : undefined}
          >
            <Switch title="Boring sidebar" value={folders} update={props.setFolders} />
          </Row>
          {folders && <FieldControl field={folderRows} controller={controller} scope={scope} />}
        </Group>
      )}
      {page === "About" && (
        <>
          <Group title="App">
            <Row
              id="about"
              title="Version"
              description={
                "W Code Bun " + version + (info.desktop ? " · Electrobun desktop" : " · Web workbench")
              }
            >
              <img src="/mark.svg" className="brand" alt="W Code" />
            </Row>
          </Group>
          <Group title="Legal">
            <Licenses />
          </Group>
        </>
      )}
      {page === "Archive" && (
        <ArchivedThreads
          {...{ state, restore, remove }}
          projects={projects.list}
          format={prefs.timeFormat}
          ask={prefs.confirmDelete}
          report={(error) => setMessage(error instanceof Error ? error.message : String(error))}
        />
      )}
      {message && <p role="status">{message}</p>}
    </>
  );
}
