import { useEffect, useMemo, useRef, useState } from "react";
import type { Info, PreferenceSnapshot, State } from "@w-code/contracts";
import {
  applyPatch,
  resolvePreferences,
  type StoredPreferences,
  type PreferencePatch,
  type Preferences,
  type Scope,
} from "@w-code/preferences";
import { isLocked, type Policy } from "@w-code/policy";
import { resolveLook, themeFor, type Look } from "@w-code/themes";
import * as Effect from "effect/Effect";
import { hostChanges, runtime } from "../app/api";
import { onChanges } from "../app/subscriptions";
import { callEffect } from "../app/transport";
import { reloadModels } from "../chat/useModels";
import { t } from "../i18n";
import type { Page } from "./catalog";

export function withLegacyDefaults(
  preferences: PreferenceSnapshot | undefined,
  state: State,
  policy?: Policy,
): PreferenceSnapshot {
  const device = preferences?.device ?? {};
  // Until a theme is chosen here, keep the one an older build saved with the project.
  const chosen = ["mode", "lightTheme", "darkTheme"].some((key) => Object.hasOwn(device, key));
  const legacy: Partial<Preferences> = {
    ...(!chosen && {
      mode: state.theme === "light" ? "light" : "dark",
      darkTheme: state.theme === "dark" ? "dark" : "midnight",
    }),
    boringSidebarEnabled: !!state.threadbar?.folders,
    fontSize: state.fontSize,
    wordWrap: state.wordWrap,
  };
  // Nobody chose these here, so a default from the administrator goes first.
  for (const key of Object.keys(policy?.settings ?? {}) as (keyof Preferences)[]) delete legacy[key];
  return {
    device: { ...legacy, ...device },
    keybindingsProblem: preferences?.keybindingsProblem,
    projects: preferences?.projects ?? {},
    shared: preferences?.shared,
  };
}

type Write = {
  scope: Scope;
  patch: PreferencePatch;
  project?: string;
  complete?: (ok: boolean) => void;
};
function applyWrite(
  snapshot: PreferenceSnapshot,
  { scope, patch, project, complete }: Write,
): PreferenceSnapshot {
  if (complete) return snapshot;
  if (scope === "device")
    return { ...snapshot, device: applyPatch(pair(snapshot), scope, patch).device };
  if (project === undefined) return snapshot;
  const next = applyPatch(pair(snapshot, project), scope, patch).project;
  return { ...snapshot, projects: { ...snapshot.projects, [project]: next } };
}
function pair(snapshot: PreferenceSnapshot, project?: string, policy?: Policy): StoredPreferences {
  return {
    device: snapshot.device,
    project: (project !== undefined && snapshot.projects[project]) || {},
    shared: project === undefined ? undefined : snapshot.shared?.[project],
    policy,
  };
}

// Serialize writes and replay pending edits on the last acknowledged snapshot.
// `project` is the project of the selected thread. Its overrides apply while it is selected.
export function useSettings(
  info: Info,
  state: State,
  change: (patch: Partial<State>) => void,
  report: (error: unknown) => void,
  project?: string,
) {
  const { policy } = info;
  const [snapshot, setSnapshot] = useState(() => withLegacyDefaults(info.preferences, state, policy));
  const saved = useRef(snapshot);
  const pending = useRef<Write[]>([]);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const [startPage, startAt] = useState<{ page: Page; project?: string; row?: string }>();
  const [light, setLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  // The project the settings dialog edits. It starts as the selected thread's project.
  const [chosen, choose] = useState<string>();
  const edited = chosen ?? project;
  const stored = useMemo(() => pair(snapshot, edited, policy), [snapshot, edited]);
  const preferences = useMemo(
    () => resolvePreferences(pair(snapshot, project, policy)),
    [snapshot, project],
  );
  /** Takes what the host has saved. It lists the models by these settings too. */
  function take(latest: PreferenceSnapshot) {
    const models = () => {
      const { customModels, hiddenModels } = saved.current.device;
      return JSON.stringify([customModels, hiddenModels]);
    };
    const before = models();
    saved.current = withLegacyDefaults(latest, state, policy);
    if (models() !== before) reloadModels();
  }
  const [preview, setPreview] = useState<Look | null>(null);
  const { mode, customThemes } = preferences;
  const appearance = mode === "system" ? (light ? "light" : "dark") : mode;
  const themeId = preferences[`${appearance}Theme`];
  const resolved = useMemo(
    () => resolveLook(themeId, appearance, customThemes),
    [themeId, appearance, customThemes],
  );
  /** The theme whose style sheet is shown until the user keeps it or time runs out. */
  const [cssTrial, tryCss] = useState<string>();
  const look = preview ?? resolved;
  const theme = look.base;
  useEffect(() => {
    // Another window, or an agent, can change preferences too.
    return runtime.runCallback(
      onChanges(
        (refresh) => {
          window.addEventListener("focus", refresh);
          hostChanges.addEventListener("change", refresh);
          return () => {
            window.removeEventListener("focus", refresh);
            hostChanges.removeEventListener("change", refresh);
          };
        },
        Effect.gen(function* () {
          const before = saved.current;
          if (pending.current.length) return;
          const latest = yield* callEffect("preferences");
          if (before !== saved.current || pending.current.length) return;
          take(latest);
          setSnapshot(saved.current);
        }).pipe(Effect.catch((error) => Effect.sync(() => report(error)))),
      ),
    );
  }, []);
  useEffect(() => {
    const media = matchMedia("(prefers-color-scheme: light)");
    const listener = () => setLight(media.matches);
    media.addEventListener("change", listener);
    return () => media.removeEventListener("change", listener);
  }, []);
  useEffect(() => {
    if (
      theme !== state.theme ||
      preferences.fontSize !== state.fontSize ||
      preferences.wordWrap !== state.wordWrap
    )
      change({ theme, fontSize: preferences.fontSize, wordWrap: preferences.wordWrap });
  }, [theme, preferences.fontSize, preferences.wordWrap]);
  function write(
    scope: Scope,
    patch: PreferencePatch,
    ids: readonly string[] = edited === undefined ? [] : [edited],
  ) {
    if (scope === "project" && !ids.length) return;
    setFailure("");
    // A theme, for example, is saved even when the policy decides which one is used.
    const open = Object.entries(patch).filter(([key]) => !isLocked(policy, key as keyof Preferences));
    if (policy && !open.length && Object.keys(patch).length)
      return report(Error(t("Managed by {organization}", { organization: policy.organization })));
    patch = Object.fromEntries(open);
    const items: Write[] =
      scope === "device" ? [{ scope, patch }] : ids.map((project) => ({ scope, patch, project }));
    setSnapshot((current) => items.reduce(applyWrite, current));
    const queue = pending.current;
    queue.push(...items);
    if (queue.length === items.length) runtime.runFork(flush());
  }
  // An undefined argument would arrive as null and name a project.
  const flush = Effect.fn("Settings.flush")(function* () {
    const queue = pending.current;
    while (queue.length) {
      const { scope, patch, project, complete } = queue[0];
      const write =
        project === undefined
          ? callEffect("preferences", scope, patch)
          : callEffect("preferences", scope, patch, project);
      yield* Effect.match(write, {
        onSuccess(latest) {
          take(latest);
          complete?.(true);
        },
        onFailure(error) {
          complete?.(false);
          setFailure("Could not save settings. " + String(error));
          report(error);
        },
      });
      queue.shift();
      setSnapshot(queue.reduce(applyWrite, saved.current));
    }
  });
  return {
    /** What the settings dialog shows: the device values and the edited project's overrides. */
    stored,
    /** The same for any project. */
    storedOf: (id: string) => pair(snapshot, id, policy),
    /** The projects whose overrides are edited together: the checkouts of the edited one. */
    members: edited === undefined ? [] : [edited],
    preferences,
    /** The shells the host found, its default first. */
    foundShells: info.terminalProfiles ?? [],
    /** Takes the saved overrides of a project that was added after the app started. */
    adopt(id: string, overrides: StoredPreferences["project"], shared: StoredPreferences["shared"]) {
      saved.current = {
        ...saved.current,
        projects: { ...saved.current.projects, [id]: overrides },
        shared: { ...saved.current.shared, [id]: shared },
      };
      setSnapshot(pending.current.reduce(applyWrite, saved.current));
    },
    /**
     * The settings a thread of this project starts with. It reads the latest values, so it
     * holds for a project adopted in the same event.
     */
    preferencesOf: (id?: string) =>
      resolvePreferences(pair(pending.current.reduce(applyWrite, saved.current), id, policy)),
    appearance,
    look,
    activeTheme: themeFor(themeId, appearance, customThemes),
    cssTrial,
    tryCss,
    setPreview,
    keybindingsProblem: snapshot.keybindingsProblem,
    // Keep the editor mounted with its draft until the host accepts the change.
    saveBindings(bindings: Preferences["bindings"]) {
      setFailure("");
      return new Promise<boolean>((complete) => {
        const queue = pending.current;
        queue.push({ scope: "device", patch: { bindings }, complete });
        if (queue.length === 1) runtime.runFork(flush());
      });
    },
    write,
    open,
    setOpen(value: boolean) {
      choose(undefined);
      startAt(undefined);
      setOpen(value);
    },
    /** The page the dialog opens with, and the project it is about or the row it shows there. */
    startPage,
    openPage(page: Page, project?: string, row?: string) {
      choose(project);
      startAt({ page, project, row });
      setOpen(true);
    },
    failure,
    edited,
    choose,
  };
}
export type SettingsController = ReturnType<typeof useSettings>;
