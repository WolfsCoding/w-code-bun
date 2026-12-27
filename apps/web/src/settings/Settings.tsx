import { Fragment } from "react";
import { ProjectGithubAccount } from "./GithubAccounts";
import { SourceControl } from "./SourceControl";
import { useLayoutEffect, useRef, useState } from "react";
import { Undo2, X } from "@w-code/icons";
import {
  baseline,
  defaults,
  resolvePreferences,
  sameValue,
  sharedKeys,
  type Scope,
  type Preferences,
} from "@w-code/preferences";
import { backgroundKeys } from "@w-code/preferences/background";
import { t } from "../i18n";
import type { Info, State, Thread } from "@w-code/contracts";
import type { ProjectActions } from "../app/workspace";
import { PolicyBanner } from "../policy/Managed";
import { DialogActions, DialogButton } from "../ui/dialogs";
import { Appearance } from "./Appearance";
import { DeviceEnvironments } from "./deviceEnvironments";
import { BrowserField } from "../browser/BrowserField";
import { WorktreeField } from "./WorktreeField";
import type { ProjectGroup } from "../projects/order";
import { Advanced, FieldControl, fieldKeys, Group } from "./Controls";
import { Keybindings } from "./Keybindings";
import { Labs } from "./Labs";
import { About, type LegalPage } from "./About";
import { LocalPages } from "./LocalPages";
import { McpServers } from "./McpServers";
import { Skills } from "./Skills";
import { Navigation } from "./Navigation";
import { SharingAccess } from "./SharingAccess";
import { ProjectsPage } from "./Projects";
import { ScopeBar, type ScopeBarProps } from "./ScopeBar";
import { ArchivedThreads } from "./ArchivedThreads";
import { Telemetry } from "./Telemetry";
import { ScheduledTasks } from "../tasks/ScheduledTasks";
import { allFields, applies, pages, scoped, type Context, type Page } from "./catalog";
import type { SettingsController } from "./preferences";
import "./settings.css";

const mac = navigator.platform.startsWith("Mac");
// What a thread starts with, and shortcuts, have their own resets. Saved themes are the user's work.
const kept = new Set<keyof Preferences>([
  "labsWarningAccepted",
  "customThemes",
  "deviceMachines",
  "defaultProvider",
  "defaultAccount",
  "fallbackModel",
  "defaultAccess",
  "codexModel",
  "claudeModel",
  "effort",
  "reuseModel",
  "reuseTabs",
  "hiddenPaths",
  "fileGroups",
  "projectGroupingRules",
  "defaultActions",
  "bindings",
  "telemetryTier",
]);
const restorable = (Object.keys(defaults) as (keyof Preferences)[]).filter((key) => !kept.has(key));

type Props = {
  controller: SettingsController;
  info: Info;
  projects: ProjectActions;
  state: State;
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
  openSetup: () => void;
  openImport: () => void;
  importNative: (thread: Thread) => void;
  /** Changes whenever scheduled tasks or their runs changed. */
  taskVersion: number;
  /** Why the SnapShot shortcuts do not work. */
  snapShotProblem: string;
  deviceState?: import("@w-code/devices").DeviceState;
  openThread: (id: string) => void;
};
export function Settings({
  controller: saved,
  info,
  projects,
  state,
  taskVersion,
  snapShotProblem,
  deviceState,
  openThread,
  openImport,
  importNative,
  ...actions
}: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const backdrop = useRef(false);
  const [page, setPage] = useState<Page>(saved.startPage?.page ?? "General");
  const [scope, setScope] = useState<Scope>(
    saved.startPage?.project === undefined ? "device" : "project",
  );
  const groups =
    page === "Projects" || page === "Archive" || page === "Scheduled tasks"
      ? projects.every
      : projects.every.flatMap((group) => {
          const [lead, ...rest] = group.filter((item) => !item.archived);
          return lead ? [[lead, ...rest] satisfies ProjectGroup] : [];
        });
  const holdsEdited = (group: ProjectGroup) => group.some((item) => item.id === saved.edited);
  // The project whose overrides the scoped pages edit: the selected thread's, or a chosen one.
  const group = groups.find(holdsEdited);
  const project = group?.find((item) => item.id === saved.edited);
  // A project's checkouts are edited together until one of them is picked.
  const [narrowed, narrow] = useState(false);
  const checkout = narrowed && group && group.length > 1 ? project : undefined;
  const members = checkout ? [checkout] : (group ?? []);
  const ids = members.map(({ id }) => id);
  const controller: SettingsController = {
    ...saved,
    members: ids,
    write: (scope, patch, targets = ids) => saved.write(scope, patch, targets),
  };
  if (scope === "project" && !projects.every.some(holdsEdited)) setScope("device");
  const [target, reveal] = useState<{ id?: string; legal?: LegalPage }>({ id: controller.startPage?.row });
  const [confirm, setConfirm] = useState(false);
  const [sectionKey, remount] = useState(0);
  const device = resolvePreferences(controller.stored, "device");
  // A locked setting always equals its baseline.
  const base = baseline(info.policy);
  const changed = restorable.filter((key) => !sameValue(device[key], base[key]));
  const changedTitles = [
    ...(changed.some((key) => ["mode", "lightTheme", "darkTheme"].includes(key))
      ? [t("Colors & themes")]
      : []),
    ...(changed.some(key => key === "backgroundProfile" || backgroundKeys.some(id => id === key && id !== "providerCheckSeconds")) ? [t("Background activity")] : []),
    ...(changed.includes("logsAfterDays") ? [t("Delete old rotated logs")] : []),
    ...(changed.includes("browserArtifactsAfterDays") ? [t("Delete old browser artifacts")] : []),
    ...(changed.includes("agentFeedback") ? [t("Agent feedback")] : []),
    ...allFields
      .filter((field) => fieldKeys(field).some((key) => changed.includes(key)))
      .map((field) => t(field.title)),
  ];
  function close() {
    if (document.activeElement instanceof HTMLElement) document.activeElement.blur();
    dialog.current?.close();
    controller.setOpen(false);
  }
  useLayoutEffect(() => {
    const el = dialog.current!;
    el.showModal();
    el.focus();
    return () => el.close();
  }, []);
  useLayoutEffect(() => {
    if (!target.id) {
      content.current?.scrollTo(0, 0);
      return;
    }
    const id = target.id === "twoLineFolderRows" ? "boringSidebarEnabled"
      : target.id === "workflowSkippedRunsKept" ? "workflowsEnabled" : target.id;
    const row = document.getElementById("pref-" + id);
    if (!row) return;
    row.scrollIntoView({ block: "center" });
    if (!dialog.current?.querySelector(".pref-search input:focus")) row.focus({ preventScroll: true });
    const animation = row.animate(
      [{ backgroundColor: "var(--active)" }, { backgroundColor: "transparent" }],
      { duration: controller.preferences.reducedMotion ? 0 : 1500 },
    );
    return () => animation.cancel();
  }, [target]);
  function go(next: Page, id?: string) {
    if (
      document.activeElement instanceof HTMLInputElement &&
      !document.activeElement.closest(".pref-search")
    )
      document.activeElement.blur();
    // A result can be behind a filter or a closed fold. Both start from the target.
    if ((id === "promptFont" || id === "terminalFont") && !device.separateFonts)
      controller.write("device", { separateFonts: true });
    if (id) remount((i) => i + 1);
    setPage(next);
    reveal({ id });
  }
  function choose(id?: string) {
    if (id !== undefined) controller.choose(id);
    setScope(id === undefined ? "device" : "project");
    narrow(false);
    reveal({});
  }
  const showScope = scoped.has(page) && groups.length > 0;
  const selected = showScope && project ? scope : "device";
  const scopeBar: ScopeBarProps = {
    projects, groups, checkout,
    group: selected === "project" ? group : undefined,
    chooseProject: choose,
    chooseCheckout(id) {
      if (id !== undefined) controller.choose(id);
      narrow(id !== undefined);
    },
  };
  const context: Context = {
    popouts: !!info.popouts,
    fastCheckout: info.fastWorktreeCheckout,
    desktop: info.desktop,
    updates: info.updates,
    cliCommand: info.cliCommand,
    paired: !!info.remote?.device,
    snapShots: !!info.snapShots,
    windows: info.windows,
    mac,
    scope: selected,
    preferences: resolvePreferences(controller.stored, selected),
  };
  if (page === "Worktrees" && selected === "project") {
    const values = ids.map((id) => resolvePreferences(controller.storedOf(id)));
    context.mixedWorktreeMode = values.some((p) => p.worktreeCleanup !== context.preferences.worktreeCleanup);
    context.mixedBranchNaming = values.some((p) => p.branchNaming !== context.preferences.branchNaming);
  }
  return (
    <dialog
      ref={dialog}
      className="pref-modal"
      aria-label={t("Settings")}
      onCancel={(e) => {
        e.preventDefault();
        if (!confirm) close();
      }}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.stopPropagation();
          if (e.nativeEvent.isComposing || e.repeat) {
            e.preventDefault();
            return;
          }
          if (confirm) {
            e.preventDefault();
            setConfirm(false);
          }
        }
      }}
      onPointerDown={(e) => {
        backdrop.current = e.target === e.currentTarget;
      }}
      onClick={(e) => {
        if (backdrop.current && e.target === e.currentTarget && !confirm) close();
        backdrop.current = false;
      }}
    >
      <div className="pref-shell" inert={confirm}>
        <Navigation page={page === "Diagnostics" ? "Maintenance" : page} context={context} go={go} />
        <div className="pref-main">
          <div className="pref-header">
            <div className="pref-crumb" aria-label={t("Settings breadcrumb")}>
              <span>{t("Settings")}</span>/
              {page === "Diagnostics" && <><button onClick={() => go("Maintenance")}>{t("Maintenance")}</button>/</>}
              {target.legal && <><button onClick={() => go("About")}>{t("About")}</button>/</>}
              <strong className="clip">{t(target.legal ?? page)}</strong>
            </div>
            {page === "General" && (
              <button
                disabled={!changed.length}
                aria-label={t("Restore defaults")}
                onClick={() => setConfirm(true)}
              >
                <Undo2 />
                <span>{t("Restore defaults")}</span>
              </button>
            )}
            <button data-tip aria-label={t("Close")} aria-keyshortcuts="Escape" onClick={close}>
              <X />
            </button>
          </div>
          {controller.failure && <p role="alert">{controller.failure}</p>}
          <div className="scroll pref-scroll" ref={content} aria-label={t("Settings content")}>
            <div className="pref-page" data-page={page} key={page + (page === "Archive" ? "" : selected) + sectionKey}>
              {page === "General" && <PolicyBanner />}
              {page === "Archive" ? (
                <ArchivedThreads
                  {...{ scopeBar, info }}
                  threads={state.threads}
                  preferences={context.preferences}
                  restore={actions.restore}
                  remove={actions.remove}
                />
              ) : showScope && page!=="Devices" && page!=="Scheduled tasks" && <ScopeBar {...scopeBar} />}
              {page === "Appearance" && (
                <section className="pref-colors">
                  <h2 className="pref-hidden">{t("Colors & themes")}</h2>
                  <Appearance controller={controller} desktop={info.desktop} />
                </section>
              )}
              {page === "SnapShots" && snapShotProblem && <p role="alert">{snapShotProblem}</p>}
              {page === "SnapShots" && !info.snapShots && (
                <p>{t("SnapShots are available in the W Code desktop app on Windows.")}</p>
              )}
              {page === "Devices" && (
                <DeviceEnvironments
                  controller={controller}
                  scope={selected}
                  state={deviceState}
                  bar={scopeBar}
                  linked={!!info.remote && !info.remote.device}
                  readOnly={!!info.remote?.scopes && !info.remote.scopes.includes("settings")}
                />
              )}
              {page !== "Devices" && pages[page]?.map(({ title, hideTitle, fields, advanced = [] }) => {
                const visible = (field: (typeof fields)[number]) =>
                  applies(field, page === "Browser" ? { ...context, scope: "device" } : context);
                const shown = fields.filter(visible);
                const more = advanced.filter(visible);
                const row = (field: (typeof fields)[number]) => field.id === "telemetryTier" ? (
                  <Telemetry key={field.id} {...{controller, info}} privacy={() => {setPage("About"); reveal({legal:"Privacy policy"});}} />
                ) : (
                  page === "Worktrees"
                    ? <WorktreeField key={field.id + selected + ids.join()} {...{field, controller}} scope={selected} projects={projects.list} choose={choose} />
                    : page === "Browser"
                    ? <BrowserField key={field.id} {...{ field, controller, info }} scope={selected} />
                    : <FieldControl key={field.title} {...{ field, controller }} scope={selected} />
                );
                return (
                  shown.length + more.length > 0 && (
                    <Fragment key={title}>
                      {page === "Source control & issues" && title === "Commits & pull requests" && (
                        <SourceControl
                          controller={controller}
                          projects={projects.list}
                          target={target.id}
                        />
                      )}
                      <Group title={t(title)} hideTitle={hideTitle}>
                        {page === "Source control & issues" &&
                          title === "Repositories" &&
                          selected === "project" && (
                            <ProjectGithubAccount key={ids.join()} projects={members} />
                          )}
                        {shown.map(row)}
                        {more.length > 0 && (
                          <Advanced open={more.some((field) => field.id === target.id)}>
                            {more.map(row)}
                          </Advanced>
                        )}
                      </Group>
                    </Fragment>
                  )
                );
              })}
              {page === "Keybindings" && (
                <Keybindings controller={controller} scope={selected} desktop={info.desktop} projects={projects} />
              )}
              {page === "Tools" && (
                <>
                  <McpServers {...{ controller, projects }} scope={selected} />
                  <Skills controller={controller} />
                </>
              )}
              {page === "Projects" && (
                <ProjectsPage
                  {...{ controller, projects, members, choose }}
                  group={selected === "project" ? group : undefined}
                  openImport={() => {
                    close();
                    openImport();
                  }}
                />
              )}
              {page === "Workflows" && !device.workflowsEnabled && (
                <section id="pref-workflows">
                  <p>{t("Turn on Workflows in Labs to start or resume runs.")}</p>
                  <button className="pref-action" onClick={() => go("Labs", "workflowsEnabled")}>{t("Settings → Labs")}</button>
                </section>
              )}
              {(page === "Scheduled tasks" || (page === "Workflows" && device.workflowsEnabled)) && (
                <ScheduledTasks
                  key={page}
                  workflows={page === "Workflows"}
                  scopeBar={scopeBar} info={info}
                  linked={target.id?.startsWith("task-") ? target.id.slice(5) : undefined}
                  {...{ controller, projects }}
                  threads={state.threads}
                  version={taskVersion}
                  open={(thread) => {
                    close();
                    openThread(thread);
                  }}
                />
              )}
              {page === "Labs" && <Labs linked={!!info.remote && !info.remote.device} readOnly={!!info.remote?.scopes && !info.remote.scopes.includes("settings")} {...{controller, context}} connect={() => go("Sharing & access")} />}
              {page === "Sharing & access" && <SharingAccess info={info} target={target.id} />}
              {page === "About" && (
                <About
                  info={info}
                  legal={target.legal}
                  showLegal={(legal) => reveal({ legal })}
                  openSetup={() => {
                    close();
                    actions.openSetup();
                  }}
                  connect={() => go("Sharing & access")}
                />
              )}
              <LocalPages
                {...{ controller, info, project, state, page, go, importNative }}
                openProjects={projects.every.flat().filter((item) => !item.archived)}
                target={target.id}
                scope={selected}
              />
            </div>
          </div>
        </div>
      </div>
      {confirm && (
        <div className="pref-confirm">
          <div role="alertdialog" aria-modal="true" aria-label={t("Restore defaults")}>
            <div className="wc-confirm-copy">
              <h2>{t("Restore defaults?")}</h2>
              <p>
                {t(
                  "This resets {list}. Your project overrides, new thread defaults and hotkeys stay the same.",
                  { list: changedTitles.join(", ") },
                )}
              </p>
            </div>
            <DialogActions>
              <DialogButton autoFocus onClick={() => setConfirm(false)}>
                {t("Cancel")}
              </DialogButton>
              <DialogButton
                variant="primary"
                onClick={() => {
                  controller.write(
                    "device",
                    Object.fromEntries(
                      changed.map((key) => [key, sharedKeys.has(key) ? null : base[key]]),
                    ),
                  );
                  setConfirm(false);
                }}
              >
                {t("Restore defaults")}
              </DialogButton>
            </DialogActions>
          </div>
        </div>
      )}
    </dialog>
  );
}
