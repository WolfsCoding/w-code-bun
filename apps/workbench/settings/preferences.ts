import { useEffect, useMemo, useRef, useState } from "react";
import type { Info, PreferenceSnapshot, State } from "../../../packages/protocol";
import {
  applyPatch,
  resolvePreferences,
  type StoredPreferences,
  type PreferencePatch,
  type Scope,
} from "../../../packages/preferences";
import { resolveLook, type Look } from "../../../packages/themes";
import { call } from "../api";

export function withLegacyDefaults(
  preferences: PreferenceSnapshot | undefined,
  state: State,
): PreferenceSnapshot {
  const device = preferences?.device ?? {};
  // Until a theme is chosen here, keep the one an older build saved with the project.
  const chosen = ["mode", "lightTheme", "darkTheme"].some((key) => Object.hasOwn(device, key));
  return {
    device: {
      ...(!chosen && {
        mode: state.theme === "light" ? "light" : "dark",
        darkTheme: state.theme === "dark" ? "dark" : "midnight",
      }),
      fontSize: state.fontSize,
      wordWrap: state.wordWrap,
      ...device,
    },
    projects: preferences?.projects ?? {},
  };
}

type Write = { scope: Scope; patch: PreferencePatch; project?: string };
function applyWrite(snapshot: PreferenceSnapshot, { scope, patch, project }: Write): PreferenceSnapshot {
  if (scope === "device")
    return { ...snapshot, device: applyPatch(pair(snapshot), scope, patch).device };
  if (project === undefined) return snapshot;
  const next = applyPatch(pair(snapshot, project), scope, patch).project;
  return { ...snapshot, projects: { ...snapshot.projects, [project]: next } };
}
function pair(snapshot: PreferenceSnapshot, project?: string): StoredPreferences {
  return {
    device: snapshot.device,
    project: (project !== undefined && snapshot.projects[project]) || {},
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
  const [snapshot, setSnapshot] = useState(() => withLegacyDefaults(info.preferences, state));
  const saved = useRef(snapshot);
  const pending = useRef<Write[]>([]);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const [startProject, startAt] = useState<string>();
  const [light, setLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  // The project the settings dialog edits. It starts as the selected thread's project.
  const [chosen, choose] = useState<string>();
  const edited = chosen ?? project;
  const stored = useMemo(() => pair(snapshot, edited), [snapshot, edited]);
  const preferences = useMemo(() => resolvePreferences(pair(snapshot, project)), [snapshot, project]);
  const [preview, setPreview] = useState<Look | null>(null);
  const { mode, customThemes } = preferences;
  const appearance = mode === "system" ? (light ? "light" : "dark") : mode;
  const themeId = preferences[`${appearance}Theme`];
  const resolved = useMemo(
    () => resolveLook(themeId, appearance, customThemes),
    [themeId, appearance, customThemes],
  );
  const look = preview ?? resolved;
  const theme = look.base;
  useEffect(() => {
    // Another window on this profile can change preferences while this one is inactive.
    let active = true;
    async function refresh() {
      const before = saved.current;
      if (pending.current.length) return;
      try {
        const latest = await call("preferences");
        if (!active || before !== saved.current || pending.current.length) return;
        saved.current = withLegacyDefaults(latest, state);
        setSnapshot(saved.current);
      } catch (error) {
        if (active) report(error);
      }
    }
    window.addEventListener("focus", refresh);
    return () => {
      active = false;
      window.removeEventListener("focus", refresh);
    };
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
  function write(scope: Scope, patch: PreferencePatch) {
    if (scope === "project" && edited === undefined) return;
    setFailure("");
    const item: Write = { scope, patch, project: scope === "project" ? edited : undefined };
    setSnapshot((current) => applyWrite(current, item));
    const queue = pending.current;
    queue.push(item);
    if (queue.length === 1) void flush();
  }
  async function flush() {
    const queue = pending.current;
    while (queue.length) {
      const { scope, patch, project } = queue[0];
      try {
        // An undefined argument would arrive as null and name a project.
        const result = await (project === undefined
          ? call("preferences", scope, patch)
          : call("preferences", scope, patch, project));
        saved.current = withLegacyDefaults(result, state);
      } catch (error) {
        setFailure("Could not save settings. " + String(error));
        report(error);
      }
      queue.shift();
      setSnapshot(queue.reduce(applyWrite, saved.current));
    }
  }
  return {
    /** What the settings dialog shows: the device values and the edited project's overrides. */
    stored,
    preferences,
    /** Takes the saved overrides of a project that was added after the app started. */
    adopt(id: string, overrides: StoredPreferences["project"]) {
      saved.current = {
        ...saved.current,
        projects: { ...saved.current.projects, [id]: overrides },
      };
      setSnapshot(pending.current.reduce(applyWrite, saved.current));
    },
    /**
     * The settings a thread of this project starts with. It reads the latest values, so it
     * holds for a project adopted in the same event.
     */
    preferencesOf: (id?: string) =>
      resolvePreferences(pair(pending.current.reduce(applyWrite, saved.current), id)),
    appearance,
    look,
    setPreview,
    write,
    open,
    setOpen(value: boolean) {
      choose(undefined);
      startAt(undefined);
      setOpen(value);
    },
    /** The project whose panel the dialog opens with, instead of its first page. */
    startProject,
    openProject(id: string) {
      choose(undefined);
      startAt(id);
      setOpen(true);
    },
    failure,
    edited,
    choose,
  };
}
export type SettingsController = ReturnType<typeof useSettings>;

export function chord(
  event: Pick<KeyboardEvent, "key" | "ctrlKey" | "metaKey" | "altKey" | "shiftKey">,
) {
  const { key, ctrlKey, metaKey, altKey, shiftKey } = event;
  if (["Shift", "Control", "Meta", "Alt", "AltGraph", "Dead", "Process", "Unidentified"].includes(key))
    return "";
  return [
    ctrlKey || metaKey ? "Ctrl" : "",
    altKey ? "Alt" : "",
    shiftKey ? "Shift" : "",
    key === " " ? "Space" : key.length === 1 ? key.toUpperCase() : key,
  ]
    .filter(Boolean)
    .join("+");
}
