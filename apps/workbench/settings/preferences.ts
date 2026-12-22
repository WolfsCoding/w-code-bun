import { useEffect, useMemo, useRef, useState } from "react";
import type { Info, State } from "../../../packages/protocol";
import {
  applyPatch,
  resolvePreferences,
  type StoredPreferences,
  type PreferencePatch,
  type Scope,
} from "../../../packages/preferences";
import { resolveLook, type Look } from "../../../packages/themes";
import { call } from "../api";

export function withLegacyDefaults(info: Info, state: State): StoredPreferences {
  const device = info.preferences?.device ?? {};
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
    project: info.preferences?.project ?? {},
  };
}

// Serialize writes and replay pending edits on the last acknowledged snapshot.
export function useSettings(
  info: Info,
  state: State,
  change: (patch: Partial<State>) => void,
  report: (error: unknown) => void,
) {
  const [stored, setStored] = useState(() => withLegacyDefaults(info, state));
  const saved = useRef(stored);
  const pending = useRef<{ scope: Scope; patch: PreferencePatch }[]>([]);
  const [failure, setFailure] = useState("");
  const [open, setOpen] = useState(false);
  const [light, setLight] = useState(() => matchMedia("(prefers-color-scheme: light)").matches);
  const preferences = useMemo(() => resolvePreferences(stored), [stored]);
  const [preview, setPreview] = useState<Look | null>(null);
  const { mode, customThemes } = preferences;
  const appearance = mode === "system" ? (light ? "light" : "dark") : mode;
  const themeId = preferences[`${appearance}Theme`];
  const chosen = useMemo(
    () => resolveLook(themeId, appearance, customThemes),
    [themeId, appearance, customThemes],
  );
  const look = preview ?? chosen;
  const theme = look.base;
  useEffect(() => {
    // A second project window can change device preferences while this one is inactive.
    let active = true;
    async function refresh() {
      const before = saved.current;
      if (pending.current.length) return;
      try {
        const latest = await call("preferences");
        if (!active || before !== saved.current || pending.current.length) return;
        saved.current = withLegacyDefaults({ ...info, preferences: latest }, state);
        setStored(saved.current);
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
    setFailure("");
    setStored((current) => applyPatch(current, scope, patch));
    const queue = pending.current;
    queue.push({ scope, patch });
    if (queue.length === 1) void flush();
  }
  async function flush() {
    const queue = pending.current;
    while (queue.length) {
      const { scope, patch } = queue[0];
      try {
        const result = await call("preferences", scope, patch);
        saved.current = withLegacyDefaults({ ...info, preferences: result }, state);
      } catch (error) {
        setFailure("Could not save settings. " + String(error));
        report(error);
      }
      queue.shift();
      setStored(
        queue.reduce((current, item) => applyPatch(current, item.scope, item.patch), saved.current),
      );
    }
  }
  return { stored, preferences, appearance, look, setPreview, write, open, setOpen, failure };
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
