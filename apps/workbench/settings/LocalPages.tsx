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
import { counted, t } from "../i18n";
import { version } from "../../../package.json";
import { allowsProvider, isLocked } from "../../../packages/policy";
import { baseline, resolvePreferences } from "../../../packages/preferences";
import { Held, ManagedBy, notAllowed } from "../policy/Managed";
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
import { UpdateRow } from "../update/Update";
import { applies, autoUpdate, background, folderRows, healthCheck, type Page } from "./catalog";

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
  const wait = error ? t("Unavailable") : t("Checking…");
  const rescan = (
    <button
      data-tip
      aria-label={t("Rescan Git and hosting integrations")}
      disabled={busy}
      onClick={() => setBusy(true)}
    >
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  const found = (text?: string) => <span className={text ? "pref-found" : ""}>{text}</span>;
  return (
    <>
      <Group title={t("Version Control")} action={rescan}>
        <Row
          id="git"
          title="Git"
          description={
            status
              ? status.git
                ? found(t("Version {version}", { version: status.git }))
                : t("Not found. Install Git to use source control and worktrees.")
              : wait
          }
        />
      </Group>
      <Group title={t("Source control providers")}>
        <Row
          id="github"
          title="GitHub"
          description={
            !status
              ? wait
              : !status.gh
                ? t("GitHub CLI not found. Install gh, then run gh auth login.")
                : status.account
                  ? found(
                      t("Signed in as {account} · gh {version}", {
                        account: status.account,
                        version: status.gh,
                      }),
                    )
                  : t("gh {version} is not signed in. Run gh auth login in a terminal.", {
                      version: status.gh,
                    })
          }
        />
      </Group>
      {error && <p role="alert">{error}</p>}
    </>
  );
}

function Licenses() {
  return (
    <Row
      id="licenses"
      title={t("Open source licenses")}
      description={t("Notices for dependencies and assets used by W Code.")}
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
    .filter((thread) => thread.archivedAt)
    .sort((a, b) => b.archivedAt! - a.archivedAt!);
  const matches = archived.filter((thread) =>
    thread.title.toLowerCase().includes(query.trim().toLowerCase()),
  );
  const drop = (thread: Thread) => void remove(thread.id).catch(report);
  return (
    <section id="pref-archive" tabIndex={-1}>
      <h2 className="pref-hidden">{t("Archived threads")}</h2>
      {!archived.length ? (
        <div className="pref-group pref-empty">
          <Archive />
          <h3>{t("No archived threads")}</h3>
          <p>{t("Threads you archive stay here and can be restored at any time.")}</p>
        </div>
      ) : (
        <>
          <div className="pref-search pref-filter">
            <Search />
            <input
              placeholder={t("Search archived threads")}
              aria-label={t("Search archived threads")}
              value={query}
              onChange={(e) => search(e.target.value)}
            />
          </div>
          {matches.length ? (
            <div className="pref-group">
              {matches.map((thread) => (
                <Row
                  key={thread.id}
                  id={thread.id}
                  title={thread.title}
                  description={[
                    names.get(thread.project),
                    t("Archived {date}", { date: dateTime(thread.archivedAt!, format) }),
                    thread.createdAt &&
                      t("Created {date}", { date: dateTime(thread.createdAt, format) }),
                  ]
                    .filter(Boolean)
                    .join(" · ")}
                >
                  <button
                    data-tip={t("Restore")}
                    aria-label={t("Restore {name}", { name: thread.title })}
                    onClick={() => restore(thread.id)}
                  >
                    <ArchiveRestore />
                  </button>
                  <button
                    data-tip={t("Delete")}
                    aria-label={t("Delete {name}", { name: thread.title })}
                    onClick={() => (ask ? confirm(thread) : drop(thread))}
                  >
                    <Trash2 />
                  </button>
                </Row>
              ))}
            </div>
          ) : (
            <p>{t("No archived threads match your search.")}</p>
          )}
        </>
      )}
      {deleting && (
        <ConfirmDialog
          close={() => confirm(undefined)}
          dialog={{
            title: t("Delete thread?"),
            description: t("“{title}” and its turn history will be removed. This cannot be undone.", {
              title: deleting.title,
            }),
            confirmLabel: t("Delete"),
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
  openSetup: () => void;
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
      setMessage(t("Provider status refreshed."));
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
    <button data-tip aria-label={t("Refresh provider status")} disabled={busy} onClick={check}>
      <RefreshCw className={busy ? "spin" : ""} />
    </button>
  );
  const providers = (["codex", "claude"] as const).map((provider) => {
    const title = provider === "codex" ? "Codex" : "Claude Code";
    const id = provider === "codex" ? "codexModel" : "claudeModel";
    const value = prefs[id];
    const found = info.providers[provider];
    const { policy } = info;
    const allowed = allowsProvider(policy, provider);
    const locked = isLocked(policy, id);
    const changed =
      !locked &&
      (scope === "project" ? Object.hasOwn(stored.project, id) : value !== baseline(policy)[id]);
    return (
      <div key={provider} className="pref-provider">
        <img className="provider" alt="" src={"/" + provider + ".svg"} />
        <Row
          id={id}
          title={title}
          description={
            <>
              <span className={found ? "pref-found" : ""}>
                {policy && !allowed
                  ? notAllowed(policy)
                  : found
                    ? t("CLI detected")
                    : t("CLI not found")}
              </span>
              {policy && locked && page === "Providers" && <ManagedBy policy={policy} />}
            </>
          }
          reset={
            changed && page === "Providers"
              ? () => write(scope, { [id]: scope === "project" ? null : baseline(policy)[id] })
              : undefined
          }
        >
          {page === "Providers" && (
            <Held when={locked || !allowed}>
              <ModelInput
                title={title}
                value={value}
                provider={provider}
                save={(model) => write(scope, { [id]: model })}
              />
            </Held>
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
        <Group title={t("Desktop")}>
          {info.frontend && (
            <Row
              id="frontend"
              title={t("Custom frontend")}
              description={
                info.frontend.saved
                  ? info.frontend.active
                    ? t("This window shows {folder}", { folder: info.frontend.saved })
                    : t("Not available at the last start: {folder}", { folder: info.frontend.saved })
                  : t(
                      "Replace this workbench with a trusted build folder, such as the dist folder of your own W Code Bun checkout. Your projects, threads and running agents stay.",
                    )
              }
              reset={info.frontend.saved ? () => frontend(() => call("restoreFrontend")) : undefined}
            >
              <button className="pref-action" onClick={() => frontend(() => call("useFrontend"))}>
                <PanelTop />
                {t("Use custom frontend…")}
              </button>
            </Row>
          )}
          {project && (
            <Row
              id="frontend-window"
              title={t("Separate frontend window")}
              description={t(
                "Open a trusted build folder in a window of its own, with its own threads and settings. It will have access to {project} and your agents.",
                { project: project.name },
              )}
            >
              <button
                className="pref-action"
                onClick={() => frontend(() => callIn(project.root, "openFrontend"))}
              >
                <PanelTop />
                {t("Open in new window…")}
              </button>
            </Row>
          )}
        </Group>
      )}
      {page === "Providers" && (
        <Group title={t("Providers")} action={refresh}>
          {providers}
          <Row
            id="models"
            title={t("Default models")}
            description={t(
              "Enter a model ID above or leave the field empty to use the current model or CLI default. Each agent uses your local CLI sign-in.",
            )}
          >
            <button className="pref-action" onClick={() => go("Threads")}>
              {t("Thread settings")}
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
        <Group title={t("Environments")}>
          <Row
            id="local"
            title={t("Local")}
            description={info.desktop ? t("Desktop workspace") : t("Local web workspace")}
          >
            <button className="pref-action" onClick={() => go("Providers")}>
              {t("Manage providers")}
            </button>
          </Row>
        </Group>
      )}
      {page === "Maintenance" && (
        <>
          <Group title={t("Background activity")}>
            {background.map((field) => (
              <FieldControl key={field.id} field={field} controller={controller} scope={scope} />
            ))}
          </Group>
          <section id="pref-diagnostics" tabIndex={-1}>
            <Group title={t("Diagnostics")} action={refresh}>
              {providers}
              <Row id="storage" title={t("Workspace storage")} description={t("Local SQLite profile")}>
                {counted(state.threads.length, "{count} thread", "{count} threads")}
              </Row>
            </Group>
          </section>
        </>
      )}
      {page === "Labs" && (
        <Group title={t("Sidebar")}>
          <Row
            id="folders"
            title={t("Boring sidebar")}
            description={t(
              "Group sidebar threads into project folders. Pinned threads stay on top, and Snoozed and Settled stay below the folders. Applies to this project.",
            )}
            reset={folders ? () => props.setFolders(false) : undefined}
          >
            <Switch title={t("Boring sidebar")} value={folders} update={props.setFolders} />
          </Row>
          {folders && <FieldControl field={folderRows} controller={controller} scope={scope} />}
        </Group>
      )}
      {page === "About" && (
        <>
          <Group title={t("App")}>
            <Row
              id="about"
              title={t("Version")}
              description={
                "W Code Bun " +
                version +
                " · " +
                (info.desktop ? t("Electrobun desktop") : t("Web workbench"))
              }
            >
              <img src="/mark.svg" className="brand" alt="W Code" />
            </Row>
            <UpdateRow supported={!!info.updates} />
            {info.updates && <FieldControl field={autoUpdate} controller={controller} scope="device" />}
            <Row
              id="setup"
              title={t("Welcome page")}
              description={t("Check your agents and add projects, as on the first start.")}
            >
              <button className="pref-action" onClick={props.openSetup}>
                {t("Open")}
              </button>
            </Row>
          </Group>
          <Group title={t("Legal")}>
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
