import { useEffect, useState } from "react";
import { Archive, ArchiveRestore, ChevronRight, PanelTop, RefreshCw, Trash2 } from "@w-code/icons";
import { t } from "../i18n";
import { version } from "../../../../package.json";
import { resolvePreferences } from "@w-code/preferences";
import type { GitHubHost } from "@w-code/github/accounts";
import type { Info, Project, SourceControlStatus, State, Thread } from "@w-code/contracts";
import codeOss from "../../../../licenses/code-oss.txt" with { type: "text" };
import lunicons from "../../../../licenses/lunicons.txt" with { type: "text" };
import inter from "../../../../licenses/inter.txt" with { type: "text" };
import t3code from "../../../../licenses/t3code.txt" with { type: "text" };
import vscicons from "../../../../licenses/vscicons.txt" with { type: "text" };
import xterm from "../../../../licenses/xterm.txt" with { type: "text" };
import xtermFit from "../../../../licenses/xterm-fit.txt" with { type: "text" };
import { call, callIn } from "../app/api";
import { ConfirmDialog } from "../ui/dialogs";
import { dateTime } from "../app/time";
import type { ProjectActions } from "../app/workspace";
import { checkAccounts } from "../agents/accounts";
import { lower } from "../palette/match";
import { Switch } from "../ui/Switch";
import { SearchField } from "../ui/TextField";
import { FieldControl, Group, Row, type ControlProps } from "./Controls";
import { AppHealth } from "./Diagnostics";
import { Forges } from "./Forges";
import { EnterpriseHosts, GithubAccount } from "./GithubAccounts";
import { ProviderPanel } from "./ProviderPanel";
import { ProjectModels, ProviderStates } from "./Providers";
import { QuotaSources } from "./QuotaSources";
import { StorageUse } from "./Storage";
import { TextApis } from "./TextApis";
import { UpdateRow } from "../update/Update";
import {
  applies,
  autoUpdate,
  background,
  compactIdle,
  folderRows,
  healthCheck,
  type Page,
} from "./catalog";
import { CleanupResult } from "./CleanupResult";

const licenses = {
  "Code - OSS": codeOss,
  "Icons - Maintained": vscicons,
  Inter: inter,
  LunIcons: lunicons,
  "T3 Code": t3code,
  "xterm.js": xterm,
  "xterm.js fit addon": xtermFit,
};

function SourceControl() {
  const [status, setStatus] = useState<SourceControlStatus>();
  const [hosts, setHosts] = useState<GitHubHost[]>([]);
  const [busy, setBusy] = useState(true);
  const [error, setError] = useState("");
  useEffect(() => {
    if (!busy) return;
    let active = true;
    Promise.all([call("sourceControl"), call("githubHosts")])
      .then(([next, found]) => {
        if (!active) return;
        setStatus(next);
        setHosts(found);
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
  const rescanned = () => setBusy(true);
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
        >
          <GithubAccount item={hosts.find(({ host }) => host === "github.com")} changed={rescanned} />
        </Row>
        <EnterpriseHosts hosts={hosts.filter(({ host }) => host !== "github.com")} changed={rescanned} />
        <Forges group="code" />
        <Row
          id="cursor-origin"
          title="Cursor Origin"
          description={
            !status
              ? wait
              : !status.origin
                ? t("Origin CLI not found. Install origin, then run origin auth login.")
                : status.origin.account
                  ? found(t("Signed in as {account}", { account: status.origin.account }))
                  : t("The Origin CLI is not signed in. Run origin auth login in a terminal.")
          }
        />
      </Group>
      <Group title={t("Issue trackers")}>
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
  const matches = archived.filter((thread) => lower(thread.title).includes(lower(query.trim())));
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
          <SearchField
            className="pref-filter"
            placeholder={t("Search archived threads")}
            aria-label={t("Search archived threads")}
            value={query}
            onChange={(e) => search(e.target.value)}
          />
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
  go: (page: Page) => void;
};
export function LocalPages(props: Props) {
  const { controller, scope, page, info, project, projects, state, target, restore, remove, go } = props;
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState("");
  const prefs = resolvePreferences(controller.stored, scope);
  async function check() {
    setBusy(true);
    try {
      await checkAccounts();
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
                      "Replace this workbench with a trusted development server or build folder, such as your own W Code Bun checkout. Your projects, threads and running agents stay.",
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
      {page === "Providers" && scope === "device" && <ProviderPanel {...{ controller, target }} />}
      {page === "Providers" && scope === "project" && (
        <Group title={t("Providers")} action={refresh}>
          <ProjectModels controller={controller} />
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
        </Group>
      )}
      {page === "Providers" && scope === "device" && <TextApis />}
      {page === "Providers" && scope === "device" && <QuotaSources />}
      {page === "Providers" && applies(healthCheck, context) && (
        <Group title={t("Advanced")}>
          <FieldControl field={healthCheck} controller={controller} scope={scope} />
          <FieldControl field={compactIdle} controller={controller} scope={scope} />
        </Group>
      )}
      {page === "Source control & issues" && scope === "device" && <SourceControl />}
      {page === "Worktrees" && prefs.worktreeCleanup && <CleanupResult />}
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
              <ProviderStates />
            </Group>
          </section>
          <StorageUse threads={state.threads.length} />
          <AppHealth desktop={info.desktop} format={prefs.timeFormat} />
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
            <Switch label={t("Boring sidebar")} checked={folders} onChange={props.setFolders} />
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
