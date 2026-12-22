import { useLayoutEffect, useRef, useState } from "react";
import { Monitor, Undo2, X } from "lucide-react";
import {
  defaults,
  resolvePreferences,
  projectKeys,
  type Scope,
  type Preferences,
} from "../../../packages/preferences";
import type { Info, Project, State } from "../../../packages/protocol";
import { Appearance } from "./Appearance";
import { Choice, FieldControl, Group } from "./Controls";
import { Keybindings } from "./Keybindings";
import { LocalPages } from "./LocalPages";
import { Navigation } from "./Navigation";
import { fields, scoped, type Page } from "./catalog";
import type { SettingsController } from "./preferences";
import "./settings.css";

type Props = {
  controller: SettingsController;
  info: Info;
  /** The project of the selected thread. Project overrides apply to it. */
  project?: Project;
  state: State;
  detected: (providers: Info["providers"]) => void;
  restore: (id: string) => void;
};
export function Settings({ controller, info, project, state, detected, restore }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const backdrop = useRef(false);
  const [page, setPage] = useState<Page>("General");
  const [scope, setScope] = useState<Scope>("device");
  const [target, reveal] = useState<{ id?: string }>({});
  const [confirm, setConfirm] = useState(false);
  const [sectionKey, remount] = useState(0);
  const device = resolvePreferences(controller.stored, "device");
  const deviceKeys = (Object.keys(defaults) as (keyof Preferences)[]).filter(
    (key) => !projectKeys.has(key),
  );
  const changed = deviceKeys.filter((key) =>
    key === "hiddenNavigationEntries"
      ? device.hiddenNavigationEntries.length > 0
      : device[key] !== defaults[key],
  );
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
    if (!dialog.current?.querySelector("input[role=combobox]:focus")) row.focus({ preventScroll: true });
    const animation = row.animate(
      [{ backgroundColor: "var(--active)" }, { backgroundColor: "transparent" }],
      { duration: controller.preferences.reducedMotion ? 0 : 1500 },
    );
    return () => animation.cancel();
  }, [target]);
  function go(next: Page, id?: string) {
    if (document.activeElement instanceof HTMLInputElement && document.activeElement.role !== "combobox")
      document.activeElement.blur();
    if (next === "Keybindings" && id) remount((i) => i + 1);
    setPage(next);
    reveal({ id });
  }
  const showScope = scoped.has(page) && !!project;
  const selected = showScope ? scope : "device";
  return (
    <dialog
      ref={dialog}
      className="pref-modal"
      aria-label="Settings"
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
        <Navigation page={page} desktop={info.desktop} go={go} />
        <div className="pref-main">
          <div className="pref-header">
            <div className="pref-crumb" aria-label="Settings breadcrumb">
              <span>Settings</span>/
              <strong className="clip">{page === "Keybindings" ? "Hotkeys" : page}</strong>
            </div>
            {page === "General" && (
              <button
                disabled={!changed.length}
                aria-label="Restore device defaults"
                onClick={() => setConfirm(true)}
              >
                <Undo2 />
                <span>Restore device defaults</span>
              </button>
            )}
            <button title="Close (Esc)" aria-label="Close" onClick={close}>
              <X />
            </button>
          </div>
          {controller.failure && <p role="alert">{controller.failure}</p>}
          <div className="scroll pref-scroll" ref={content} aria-label="Settings content">
            <div className="pref-page" key={page + selected + sectionKey}>
              {showScope && (
                <div className="pref-scope">
                  Applying settings for{" "}
                  <Choice
                    title="Project scope"
                    options={{ device: "All projects", project: project?.name ?? "" }}
                    value={scope}
                    select={(value) => setScope(value as Scope)}
                  />
                  on{" "}
                  <span>
                    <Monitor /> Local
                  </span>
                </div>
              )}
              {page === "Appearance" && <Appearance {...{ controller, state }} />}
              {Object.entries(fields[page] ?? {}).map(([title, items]) => (
                <Group title={title} key={title}>
                  {items.map((field) => (
                    <FieldControl
                      key={field.id}
                      field={field}
                      controller={controller}
                      scope={selected}
                    />
                  ))}
                </Group>
              ))}
              {page === "Keybindings" && <Keybindings controller={controller} scope={selected} />}
              <LocalPages
                {...{ controller, info, project, state, detected, restore, page, go }}
                scope={selected}
              />
            </div>
          </div>
        </div>
      </div>
      {confirm && (
        <div className="pref-confirm">
          <div role="alertdialog" aria-modal="true" aria-label="Restore device defaults">
            <h2>Restore device defaults?</h2>
            <p>
              This resets {changed.length} device {changed.length === 1 ? "preference" : "preferences"}.
              Your project overrides, provider settings and keybindings will stay the same.
            </p>
            <div className="row">
              <button autoFocus onClick={() => setConfirm(false)}>
                Cancel
              </button>
              <button
                className="primary"
                onClick={() => {
                  controller.write(
                    "device",
                    Object.fromEntries(deviceKeys.map((key) => [key, defaults[key]])),
                  );
                  setConfirm(false);
                }}
              >
                Restore defaults
              </button>
            </div>
          </div>
        </div>
      )}
    </dialog>
  );
}
