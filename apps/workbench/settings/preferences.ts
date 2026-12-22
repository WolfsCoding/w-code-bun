import { useEffect, useMemo, useRef, useState } from "react";
import type { Info, PreferenceSnapshot, State, Theme } from "../../../packages/protocol";
import {
  applyPatch,
  resolvePreferences,
  type StoredPreferences,
  type PreferencePatch,
  type Scope,
  type Preferences,
} from "../../../packages/preferences";
import { call } from "../api";

export function withLegacyDefaults(
  preferences: PreferenceSnapshot | undefined,
  state: State,
): PreferenceSnapshot {
  return {
    device: {
      mode: state.theme === "light" ? "light" : "dark",
      darkTheme: state.theme === "dark" ? "dark" : "midnight",
      fontSize: state.fontSize,
      wordWrap: state.wordWrap,
      ...preferences?.device,
    },
    projects: preferences?.projects ?? {},
  };
}
export function effectiveTheme(prefs: Preferences, light: boolean, installed: string[]): Theme {
  if (prefs.mode === "light" || (prefs.mode === "system" && light)) return "light";
  return prefs.darkTheme === "dark" && installed.includes("dark-2026") ? "dark" : "midnight";
}

type Write = { scope: Scope; patch: PreferencePatch; project?: string };
function applyWrite(snapshot: PreferenceSnapshot, { scope, patch, project }: Write): PreferenceSnapshot {
  if (scope === "device") return { ...snapshot, device: applyPatch(pair(snapshot), scope, patch).device };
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
  const [light, setLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  const stored = useMemo(() => pair(snapshot, project), [snapshot, project]);
  const preferences = useMemo(() => resolvePreferences(stored), [stored]);
  const theme = effectiveTheme(preferences, light, state.installed);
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
    if (scope === "project" && project === undefined) return;
    setFailure("");
    const item: Write = { scope, patch, project: scope === "project" ? project : undefined };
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
        const result = await call("preferences", scope, patch, project);
        saved.current = withLegacyDefaults(result, state);
      } catch (error) {
        setFailure("Could not save settings. " + String(error));
        report(error);
      }
      queue.shift();
      setSnapshot(queue.reduce(applyWrite, saved.current));
    }
  }
  function applyTheme(theme: Theme) {
    write("device", theme === "light" ? { mode: "light" } : { mode: "dark", darkTheme: theme });
  }
  return { stored, preferences, theme, write, applyTheme, open, setOpen, failure };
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
