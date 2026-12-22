import type { Thread } from "../protocol";
import {
  defaultTheme,
  mergeThemes,
  type Appearance,
  type CustomThemePatch,
  type CustomThemes,
} from "../themes";

export const commands = {
  settings: ["Open settings", "Ctrl+,"],
  palette: ["Command palette", "Ctrl+Shift+P"],
  quickOpen: ["Go to file", "Ctrl+P"],
  newThread: ["New thread", "Ctrl+N"],
  sidebar: ["Toggle thread sidebar", "Ctrl+B"],
  save: ["Save file", "Ctrl+S"],
  search: ["Search project", "Ctrl+Shift+F"],
  explorer: ["File explorer", "Ctrl+Shift+E"],
  extensions: ["Extensions", "Ctrl+Shift+X"],
  changes: ["Source control", "Ctrl+Shift+G"],
  panel: ["Toggle side panel", "Ctrl+Alt+B"],
} as const;
export type Command = keyof typeof commands;
export type Preferences = {
  mode: Appearance | "system";
  lightTheme: string;
  darkTheme: string;
  customThemes: CustomThemes;
  fontSize: number;
  wordWrap: boolean;
  chatFontSize: number;
  notifications: boolean;
  notificationMode: "off" | "notifications" | "sound" | "notifications-and-sound";
  hiddenNavigationEntries: string[];
  projectGrouping: boolean;
  projectOrder: "updated_at" | "created_at" | "manual";
  workingSection: boolean;
  startSidebar: "auto" | "open" | "closed";
  reducedMotion: boolean;
  confirmUnpin: boolean;
  confirmArchive: boolean;
  sendShortcut: "enter" | "mod-enter" | "mod-enter-multiline";
  openAtLastMessage: boolean;
  defaultProvider: "last" | Thread["provider"];
  defaultAccess: Thread["access"];
  codexModel: string;
  claudeModel: string;
  effort: "" | NonNullable<Thread["effort"]>;
  reuseModel: boolean;
  reuseTabs: boolean;
  diffColors: "red-green" | "orange-blue";
  wrapDiff: boolean;
  bindings: Partial<Record<Command, string>>;
};
export const defaults: Preferences = {
  mode: "dark",
  lightTheme: defaultTheme.light,
  darkTheme: defaultTheme.dark,
  customThemes: {},
  fontSize: 13,
  wordWrap: false,
  chatFontSize: 13,
  notificationMode: "off",
  hiddenNavigationEntries: [],
  projectGrouping: true,
  projectOrder: "updated_at",
  workingSection: true,
  notifications: false,
  startSidebar: "auto",
  reducedMotion: false,
  confirmUnpin: false,
  confirmArchive: false,
  sendShortcut: "enter",
  openAtLastMessage: false,
  defaultProvider: "last",
  defaultAccess: "full-access",
  codexModel: "",
  claudeModel: "",
  effort: "",
  reuseModel: true,
  reuseTabs: true,
  diffColors: "red-green",
  wrapDiff: true,
  bindings: {},
};
export type Scope = "device" | "project";
export type StoredPreferences = Record<Scope, Partial<Preferences>>;
// Custom themes patch by ID, so a window with an older copy cannot drop another window's theme.
export type PreferencePatch = {
  [K in Exclude<keyof Preferences, "customThemes">]?: Preferences[K] | null;
} & { customThemes?: CustomThemePatch };
export const projectKeys = new Set<keyof Preferences>([
  "defaultProvider",
  "defaultAccess",
  "codexModel",
  "claudeModel",
  "effort",
  "reuseModel",
  "reuseTabs",
  "bindings",
]);
export const modelPattern = /^[\w][\w.:@/\[\]-]{0,199}$/;
export function binding(prefs: Preferences, id: Command) {
  return prefs.bindings[id] ?? commands[id][1];
}

export function resolvePreferences(stored: StoredPreferences, scope: Scope = "project"): Preferences {
  const device = { ...defaults, ...stored.device };
  if (scope === "device") return device;
  return { ...device, ...stored.project, bindings: { ...device.bindings, ...stored.project.bindings } };
}

export function applyPatch(stored: StoredPreferences, scope: Scope, patch: PreferencePatch) {
  const next = { ...stored[scope] };
  for (const key of Object.keys(patch) as (keyof Preferences)[]) {
    const value = patch[key];
    if (key === "customThemes") next[key] = mergeThemes(next[key] ?? {}, patch[key] ?? {});
    else if (value === null) delete next[key];
    else Object.assign(next, { [key]: value });
  }
  return { ...stored, [scope]: next };
}

export function freshThreadDefaults(previous: Thread, prefs: Preferences) {
  const provider = prefs.defaultProvider === "last" ? previous.provider : prefs.defaultProvider;
  const reuse = prefs.reuseModel && previous.provider === provider;
  return {
    provider,
    access: prefs.defaultAccess,
    model: prefs[provider === "codex" ? "codexModel" : "claudeModel"] || (reuse ? previous.model : ""),
    effort: prefs.effort || (reuse ? previous.effort : undefined),
    tabs: prefs.reuseTabs ? previous.tabs : [],
    active: prefs.reuseTabs ? previous.active : "",
  };
}
