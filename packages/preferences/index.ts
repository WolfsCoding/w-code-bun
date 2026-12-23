import type { Thread } from "../protocol";
import { managedValues, withinLimits, type Policy } from "../policy";
import {
  defaultTheme,
  mergeThemes,
  type Appearance,
  type CustomThemePatch,
  type CustomThemes,
} from "../themes";
import type { Bindings } from "./keymap";
import type { Language } from "./languages";
import type { SnoozePreset } from "./snooze";

export type Preferences = {
  mode: Appearance | "system";
  lightTheme: string;
  darkTheme: string;
  customThemes: CustomThemes;
  contrast: number;
  glassOpacity: number;
  sharedPanelWidth: boolean;
  chatWidth: "comfortable" | "wide" | "full";
  effortDisplay: "word" | "bars";
  panelAnimations: number;
  composerContext: boolean;
  interfaceFont: string;
  chatFontSize: number;
  separateFonts: boolean;
  promptFont: string;
  promptFontSize: number;
  codeFont: string;
  fontSize: number;
  terminalFont: string;
  terminalFontSize: number;
  fontSmoothing: boolean;
  wordWrap: boolean;
  notifications: boolean;
  notificationMode: "off" | "notifications" | "sound" | "notifications-and-sound";
  hiddenNavigationEntries: string[];
  showHiddenFiles: boolean;
  projectGrouping: boolean;
  projectOrder: "updated_at" | "created_at" | "manual";
  workingSection: boolean;
  startSidebar: "auto" | "open" | "closed";
  language: "system" | Language;
  timeFormat: "locale" | "12-hour" | "24-hour";
  reducedMotion: boolean;
  confirmUnpin: boolean;
  confirmArchive: boolean;
  confirmDelete: boolean;
  confirmTerminalClose: boolean;
  sendShortcut: "enter" | "mod-enter" | "mod-enter-multiline";
  /** What a message sent while a turn runs does unless the other is asked for. */
  followUpBehavior: "steer" | "queue";
  resizeImages: boolean;
  skillsInSlashMenu: boolean;
  openAtLastMessage: boolean;
  toolCalls: "showAll" | "hideSuccessful" | "hideAll" | "zen";
  announcements: "status" | "messages" | "everything";
  announceTitle: boolean;
  diffLayout: "auto" | "stacked" | "split";
  hideWhitespace: boolean;
  diffFiles: "expanded" | "collapsed";
  diffColors: "red-green" | "orange-blue";
  wrapDiff: boolean;
  openPullsInApp: boolean;
  providerCheckSeconds: number;
  addProjectFolder: string;
  defaultProvider: "last" | Thread["provider"];
  defaultAccess: Thread["access"];
  codexModel: string;
  claudeModel: string;
  effort: "" | "low" | "medium" | "high";
  /** Models starred in the model picker, as `provider:model`. */
  favoriteModels: string[];
  reuseModel: boolean;
  reuseTabs: boolean;
  snoozePresets: SnoozePreset[];
  autoSettleMerged: boolean;
  autoSettleInactive: boolean;
  autoSettleDays: number;
  autoSettleKeepPulls: boolean;
  streaming: "live" | "paragraph" | "turn";
  textProvider: "thread" | Thread["provider"];
  codexTextModel: string;
  claudeTextModel: string;
  generateTitles: boolean;
  titleInstructions: string;
  commitStyle: "repository" | "conventional" | "custom";
  commitInstructions: string;
  worktreeFolder: string;
  worktreeFromRemote: boolean;
  worktreeSubmodules: "none" | "top-level" | "recursive";
  branchPrefix: string;
  keepAwake: boolean;
  autoUpdate: boolean;
  gitFetchSeconds: number;
  twoLineFolderRows: boolean;
  bindings: Bindings;
};
export const defaults: Preferences = {
  mode: "dark",
  lightTheme: defaultTheme.light,
  darkTheme: defaultTheme.dark,
  customThemes: {},
  contrast: 100,
  glassOpacity: 80,
  sharedPanelWidth: false,
  chatWidth: "comfortable",
  effortDisplay: "word",
  panelAnimations: 0,
  composerContext: false,
  interfaceFont: "",
  chatFontSize: 13,
  separateFonts: false,
  promptFont: "",
  promptFontSize: 14,
  codeFont: "",
  fontSize: 13,
  terminalFont: "",
  terminalFontSize: 14,
  fontSmoothing: true,
  wordWrap: false,
  notificationMode: "off",
  hiddenNavigationEntries: [],
  showHiddenFiles: true,
  projectGrouping: true,
  projectOrder: "updated_at",
  workingSection: true,
  notifications: false,
  startSidebar: "auto",
  language: "system",
  timeFormat: "locale",
  reducedMotion: false,
  confirmUnpin: false,
  confirmArchive: false,
  confirmDelete: true,
  confirmTerminalClose: true,
  sendShortcut: "enter",
  followUpBehavior: "steer",
  resizeImages: true,
  skillsInSlashMenu: true,
  openAtLastMessage: false,
  toolCalls: "showAll",
  announcements: "status",
  announceTitle: false,
  diffLayout: "auto",
  hideWhitespace: true,
  diffFiles: "expanded",
  diffColors: "red-green",
  wrapDiff: true,
  openPullsInApp: true,
  providerCheckSeconds: 300,
  addProjectFolder: "",
  defaultProvider: "last",
  defaultAccess: "full-access",
  codexModel: "",
  claudeModel: "",
  effort: "",
  favoriteModels: [],
  reuseModel: true,
  reuseTabs: false,
  snoozePresets: [
    { kind: "after", minutes: 60 },
    { kind: "after", minutes: 180 },
    { kind: "at", day: "today", time: "18:00" },
    { kind: "at", day: "tomorrow", time: "09:00" },
    { kind: "at", day: "monday", time: "09:00" },
  ],
  // T3 Code settles for you by default. Here threads only move once someone asks for it.
  autoSettleMerged: false,
  autoSettleInactive: false,
  autoSettleDays: 7,
  autoSettleKeepPulls: false,
  streaming: "live",
  textProvider: "thread",
  codexTextModel: "",
  claudeTextModel: "",
  generateTitles: true,
  titleInstructions: "",
  commitStyle: "repository",
  commitInstructions: "",
  worktreeFolder: "",
  worktreeFromRemote: false,
  worktreeSubmodules: "none",
  branchPrefix: "",
  keepAwake: true,
  autoUpdate: true,
  gitFetchSeconds: 0,
  twoLineFolderRows: false,
  bindings: {},
};
/** Inclusive bounds of the numeric settings, shared by the controls and the host. */
export const ranges = {
  contrast: [50, 200],
  glassOpacity: [40, 100],
  panelAnimations: [0, 400],
  chatFontSize: [11, 24],
  promptFontSize: [11, 24],
  fontSize: [11, 24],
  terminalFontSize: [8, 24],
  providerCheckSeconds: [0, 86400],
  autoSettleDays: [1, 90],
  gitFetchSeconds: [0, 86400],
} as const;
export type NumericKey = keyof typeof ranges;
export type Scope = "device" | "project";
export type StoredPreferences = Record<Scope, Partial<Preferences>> & { policy?: Policy };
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
  "autoSettleMerged",
  "autoSettleInactive",
  "autoSettleDays",
  "autoSettleKeepPulls",
  "textProvider",
  "codexTextModel",
  "claudeTextModel",
  "generateTitles",
  "titleInstructions",
  "commitStyle",
  "commitInstructions",
  "worktreeFromRemote",
  "worktreeSubmodules",
  "branchPrefix",
  "bindings",
]);
/** Small, fast models for titles and commit messages, as T3 Code picks them. */
export const textModels: Record<Thread["provider"], string> = {
  codex: "gpt-6-luna",
  claude: "claude-haiku-5-5",
};
export const modelPattern = /^[\w][\w.:@/\[\]-]{0,199}$/;
/** Font names reach a style property, so quotes and separators never belong in one. */
export const fontPattern = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u;

/** Whether two setting values are equal, including the list and object settings. */
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function resolvePreferences(stored: StoredPreferences, scope: Scope = "project"): Preferences {
  const { policy } = stored;
  const locked = managedValues(policy, true);
  const device = { ...defaults, ...managedValues(policy, false), ...stored.device, ...locked };
  if (scope === "device") return withinLimits(device, policy);
  const bindings = { ...device.bindings, ...stored.project.bindings };
  return withinLimits({ ...device, ...stored.project, bindings, ...locked }, policy);
}
/** What the settings are before the user changes any. */
export const baseline = (policy?: Policy) =>
  policy ? resolvePreferences({ device: {}, project: {}, policy }) : defaults;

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
