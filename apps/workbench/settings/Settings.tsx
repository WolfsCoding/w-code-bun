import { useLayoutEffect, useRef, useState } from "react";
import { Monitor, Undo2, X } from "lucide-react";
import {
  baseline,
  defaults,
  resolvePreferences,
  sameValue,
  sharedKeys,
  type Scope,
  type Preferences,
} from "../../../packages/preferences";
import { rich, t } from "../i18n";
import type { Info, State } from "../../../packages/protocol";
import type { ProjectActions } from "../app/workspace";
import { PolicyBanner } from "../policy/Managed";
import { Appearance } from "./Appearance";
import { Advanced, Choice, FieldControl, fieldKeys, Group } from "./Controls";
import { Hotkeys } from "./Hotkeys";
import { LocalPages } from "./LocalPages";
import { McpServers } from "./McpServers";
import { Skills } from "./Skills";
import { Navigation } from "./Navigation";
import { ProjectsPage } from "./Projects";
import { ScheduledTasks } from "../tasks/ScheduledTasks";
import { allFields, applies, pages, scoped, type Context, type Page } from "./catalog";
import type { SettingsController } from "./preferences";
import "./settings.css";

const mac = navigator.platform.startsWith("Mac");
// What a thread starts with, and shortcuts, have their own resets. Saved themes are the user's work.
const kept = new Set<keyof Preferences>([
  "customThemes",
  "defaultProvider",
  "defaultAccess",
  "codexModel",
  "claudeModel",
  "effort",
  "reuseModel",
  "reuseTabs",
  "disabledSkills",
  "hiddenPaths",
  "fileGroups",
  "bindings",
]);
const restorable = (Object.keys(defaults) as (keyof Preferences)[]).filter((key) => !kept.has(key));

type Props = {
  controller: SettingsController;
  info: Info;
  projects: ProjectActions;
  state: State;
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
  setFolders: (folders: boolean) => void;
  openSetup: () => void;
  /** Changes whenever scheduled tasks or their runs changed. */
  taskVersion: number;
  /** Why the SnapShot shortcuts do not work. */
  snapShotProblem: string;
  openThread: (id: string) => void;
};
export function Settings({
  controller,
  info,
  projects,
  state,
  taskVersion,
  snapShotProblem,
  openThread,
  ...actions
}: Props) {
  // The project whose overrides the scoped pages edit: the selected thread's, or a chosen one.
  const project = projects.list.find((item) => item.id === controller.edited);
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const backdrop = useRef(false);
  const [page, setPage] = useState<Page>(controller.startPage?.page ?? "General");
  const [scope, setScope] = useState<Scope>("device");
  const [target, reveal] = useState<{ id?: string }>({ id: controller.startPage?.row });
  const [confirm, setConfirm] = useState(false);
  const [sectionKey, remount] = useState(0);
  const [panel, openPanel] = useState(controller.startPage?.project);
  if (panel !== undefined && ![...projects.list, ...projects.archived].some((item) => item.id === panel))
    openPanel(undefined);
  const device = resolvePreferences(controller.stored, "device");
  // A locked setting always equals its baseline.
  const base = baseline(info.policy);
  const changed = restorable.filter((key) => !sameValue(device[key], base[key]));
  const changedTitles = [
    ...(changed.some((key) => ["mode", "lightTheme", "darkTheme"].includes(key))
      ? [t("Colors & themes")]
      : []),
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
    const row = document.getElementById("pref-" + target.id);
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
    if (id) remount((i) => i + 1);
    openPanel(undefined);
    setPage(next);
    reveal({ id });
  }
  const showScope = scoped.has(page) && projects.list.length > 0;
  const selected = showScope && project ? scope : "device";
  const context: Context = {
    desktop: info.desktop,
    snapShots: !!info.snapShots,
    mac,
    scope: selected,
    preferences: resolvePreferences(controller.stored, selected),
  };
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
        <Navigation page={page} context={context} go={go} />
        <div className="pref-main">
          <div className="pref-header">
            <div className="pref-crumb" aria-label={t("Settings breadcrumb")}>
              <span>{t("Settings")}</span>/<strong className="clip">{t(page)}</strong>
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
            <div className="pref-page" key={page + selected + sectionKey}>
              {(page === "General" || page === "About") && <PolicyBanner />}
              {showScope && (
                <div className="pref-scope">
                  {rich("Applying settings for {project} on {machine}", {
                    project: (
                      <Choice
                        title={t("Project scope")}
                        options={{
                          device: t("All projects"),
                          ...Object.fromEntries(projects.list.map((item) => [item.id, item.name])),
                        }}
                        value={selected === "project" && project ? project.id : "device"}
                        select={(value) => {
                          if (value !== "device") controller.choose(value);
                          setScope(value === "device" ? "device" : "project");
                        }}
                      />
                    ),
                    machine: (
                      <span>
                        <Monitor /> {t("Local")}
                      </span>
                    ),
                  })}
                </div>
              )}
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
              {pages[page]?.map(({ title, hideTitle, fields, advanced = [] }) => {
                const shown = fields.filter((field) => applies(field, context));
                const more = advanced.filter((field) => applies(field, context));
                const row = (field: (typeof fields)[number]) => (
                  <FieldControl key={field.title} {...{ field, controller }} scope={selected} />
                );
                return (
                  shown.length + more.length > 0 && (
                    <Group key={title} title={t(title)} hideTitle={hideTitle}>
                      {shown.map(row)}
                      {more.length > 0 && (
                        <Advanced open={more.some((field) => field.id === target.id)}>
                          {more.map(row)}
                        </Advanced>
                      )}
                    </Group>
                  )
                );
              })}
              {page === "Hotkeys" && <Hotkeys controller={controller} scope={selected} />}
              {page === "MCP servers" && <McpServers projects={projects} />}
              {page === "Skills" && <Skills {...{ controller, projects }} scope={selected} />}
              {page === "Projects" && (
                <ProjectsPage
                  projects={projects}
                  selected={panel}
                  select={openPanel}
                  override={(id, page) => {
                    controller.choose(id);
                    setScope("project");
                    go(page);
                  }}
                />
              )}
              {(page === "Scheduled tasks" || page === "Workflows") && (
                <ScheduledTasks
                  key={page}
                  workflows={page === "Workflows"}
                  {...{ controller, projects }}
                  threads={state.threads}
                  version={taskVersion}
                  open={(thread) => {
                    close();
                    openThread(thread);
                  }}
                />
              )}
              <LocalPages
                {...{ controller, info, project, projects, state, page, go, ...actions }}
                openSetup={() => {
                  close();
                  actions.openSetup();
                }}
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
            <div className="wc-confirm-actions">
              <button autoFocus onClick={() => setConfirm(false)}>
                {t("Cancel")}
              </button>
              <button
                className="wc-primary"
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
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
