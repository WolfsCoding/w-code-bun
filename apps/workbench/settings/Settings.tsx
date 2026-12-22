import { useLayoutEffect, useRef, useState } from "react";
import { Monitor, Undo2, X } from "lucide-react";
import {
  defaults,
  resolvePreferences,
  sameValue,
  type Scope,
  type Preferences,
} from "../../../packages/preferences";
import type { Info, State } from "../../../packages/protocol";
import { Appearance } from "./Appearance";
import { Advanced, Choice, FieldControl, fieldKeys, Group } from "./Controls";
import { Keybindings } from "./Keybindings";
import { LocalPages } from "./LocalPages";
import { Navigation } from "./Navigation";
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
  "bindings",
]);
const restorable = (Object.keys(defaults) as (keyof Preferences)[]).filter((key) => !kept.has(key));

type Props = {
  controller: SettingsController;
  info: Info;
  state: State;
  detected: (providers: Info["providers"]) => void;
  restore: (id: string) => void;
  remove: (id: string) => Promise<void>;
  setFolders: (folders: boolean) => void;
};
export function Settings({ controller, info, state, ...actions }: Props) {
  const dialog = useRef<HTMLDialogElement>(null);
  const content = useRef<HTMLDivElement>(null);
  const backdrop = useRef(false);
  const [page, setPage] = useState<Page>("General");
  const [scope, setScope] = useState<Scope>("device");
  const [target, reveal] = useState<{ id?: string }>({});
  const [confirm, setConfirm] = useState(false);
  const [sectionKey, remount] = useState(0);
  const device = resolvePreferences(controller.stored, "device");
  const changed = restorable.filter((key) => !sameValue(device[key], defaults[key]));
  const changedTitles = [
    ...(changed.some((key) => ["mode", "lightTheme", "darkTheme"].includes(key))
      ? ["Colors & themes"]
      : []),
    ...allFields
      .filter((field) => fieldKeys(field).some((key) => changed.includes(key)))
      .map((field) => field.title),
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
    setPage(next);
    reveal({ id });
  }
  const showScope = scoped.has(page);
  const selected = showScope ? scope : "device";
  const context: Context = {
    desktop: info.desktop,
    mac,
    scope: selected,
    preferences: resolvePreferences(controller.stored, selected),
  };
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
        <Navigation page={page} context={context} go={go} />
        <div className="pref-main">
          <div className="pref-header">
            <div className="pref-crumb" aria-label="Settings breadcrumb">
              <span>Settings</span>/<strong className="clip">{page}</strong>
            </div>
            {page === "General" && (
              <button
                disabled={!changed.length}
                aria-label="Restore defaults"
                onClick={() => setConfirm(true)}
              >
                <Undo2 />
                <span>Restore defaults</span>
              </button>
            )}
            <button data-tip aria-label="Close" aria-keyshortcuts="Escape" onClick={close}>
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
                    options={{ device: "All projects", project: info.name }}
                    value={scope}
                    select={(value) => setScope(value as Scope)}
                  />
                  on{" "}
                  <span>
                    <Monitor /> Local
                  </span>
                </div>
              )}
              {page === "Appearance" && (
                <section className="pref-colors">
                  <h2 className="pref-hidden">Colors & themes</h2>
                  <Appearance controller={controller} desktop={info.desktop} />
                </section>
              )}
              {pages[page]?.map(({ title, hideTitle, fields, advanced = [] }) => {
                const shown = fields.filter((field) => applies(field, context));
                const more = advanced.filter((field) => applies(field, context));
                const row = (field: (typeof fields)[number]) => (
                  <FieldControl key={field.title} {...{ field, controller }} scope={selected} />
                );
                return (
                  shown.length + more.length > 0 && (
                    <Group key={title} {...{ title, hideTitle }}>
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
              {page === "Keybindings" && <Keybindings controller={controller} scope={scope} />}
              <LocalPages
                {...{ controller, info, state, page, go, ...actions }}
                target={target.id}
                scope={selected}
              />
            </div>
          </div>
        </div>
      </div>
      {confirm && (
        <div className="pref-confirm">
          <div role="alertdialog" aria-modal="true" aria-label="Restore defaults">
            <h2>Restore defaults?</h2>
            <p>
              This resets {changedTitles.join(", ")}. Your project overrides, new thread defaults and
              keybindings stay the same.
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
                    Object.fromEntries(changed.map((key) => [key, defaults[key]])),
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
