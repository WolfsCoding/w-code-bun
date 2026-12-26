import { modelKey, type CustomModel } from "@w-code/agents/ownModels";
import { heldAccess } from "@w-code/agents/providers";
import type { BranchNaming } from "@w-code/agents/textPrompts";
import type { Scheme, SearchEngine } from "@w-code/browser/types";
import type { DeviceMachine } from "@w-code/devices";
import type { ProjectAction, Thread } from "@w-code/contracts";
import type { ThreadStart } from "@w-code/contracts/worktree";
import { managedValues, withinLimits, type Policy } from "@w-code/policy";
import {
  defaultTheme,
  mergeThemes,
  type Appearance,
  type CustomThemePatch,
  type CustomThemes,
} from "@w-code/themes";
import type { FileGroups } from "./fileGroups";
import type { Bindings } from "./keymap";
import type { Language } from "./languages";
import { defaultNesting } from "./nesting";
import type { OwnPrices } from "./prices";
import { defaultRowLayout, type RowLayout } from "./rowLayout";
import type { SnoozePreset } from "./snooze";
import type { CustomShell } from "./shells";

/** How a project joins others in the sidebar. `repository_path` keeps the folders of one apart. */
export const groupingRules = ["repository", "repository_path", "separate"] as const;
export type GroupingRule = (typeof groupingRules)[number];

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
  /** Threads that finish make no alert and no sound. */
  alertsWhenNeeded: boolean;
  /** Sounds also play while W Code has the focus. */
  soundInFront: boolean;
  hiddenNavigationEntries: string[];
  showHiddenFiles: boolean;
  showIgnoredFiles: boolean;
  /** What was hidden by hand in the Explorer, as paths in the project's folder. */
  hiddenPaths: string[];
  fileNesting: boolean;
  /** One parent per line, such as "*.ts: ${capture}.js". */
  fileNestingPatterns: string;
  fileGroups: FileGroups;
  projectGrouping: boolean;
  /** Projects that do not follow `projectGrouping`, by id. */
  projectGroupingRules: Record<string, GroupingRule>;
  /** The actions of every project without a list of its own. */
  defaultActions: ProjectAction[];
  projectOrder: "updated_at" | "created_at" | "manual";
  workingSection: boolean;
  sidebarRowLayout: RowLayout;
  startSidebar: "auto" | "open" | "closed";
  language: "system" | Language;
  timeFormat: "locale" | "12-hour" | "24-hour";
  reducedMotion: boolean;
  confirmUnpin: boolean;
  confirmArchive: boolean;
  confirmDelete: boolean;
  confirmTerminalClose: boolean;
  richComposer: boolean;
  /** The name of the shell new terminals start, or empty for the host's own choice. */
  terminalShell: string;
  terminalShells: CustomShell[];
  sendShortcut: "enter" | "mod-enter" | "mod-enter-multiline";
  /** What a message sent while a turn runs does unless the other is asked for. */
  followUpBehavior: "steer" | "queue";
  /** Where a click on a link to a file in a reply shows it. */
  fileLinks: "dialog" | "editor";
  resizeImages: boolean;
  skillsInSlashMenu: boolean;
  /** Names of skills the agents do not get. Codex and Claude Code can know one by different names. */
  disabledSkills: string[];
  /** The account `op` reads from. Empty for its own default. */
  onePasswordAccount: string;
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
  /** The order of the comments on a pull request. */
  pullsOldestFirst: boolean;
  /** Where a plain click on a link goes. A modified click goes to the other place. */
  browserLinkTarget: "system" | "app";
  /** The editor files and projects open in. Empty takes the first one found. */
  openIn: string;
  browserSearch: SearchEngine | "custom";
  /** An address with %s in place of the words. */
  browserSearchUrl: string;
  /** What a new tab starts with. The size is "fill" or a preset, and the zoom is in percent. */
  browserSize: string;
  browserZoom: number;
  browserScheme: Scheme;
  providerCheckSeconds: number;
  addProjectFolder: string;
  defaultProvider: "last" | Thread["provider"];
  defaultAccess: Thread["access"];
  codexModel: string;
  claudeModel: string;
  effort: "" | "low" | "medium" | "high";
  /** Models starred in the model picker, as `provider:model` or `provider@account:model`. */
  favoriteModels: string[];
  /** Models the CLIs do not list, and listed ones the pickers leave out, by the same keys. */
  customModels: CustomModel[];
  hiddenModels: string[];
  /** The models the user moved, in their order, by the same keys. */
  modelOrder: string[];
  reuseModel: boolean;
  reuseTabs: boolean;
  snoozePresets: SnoozePreset[];
  autoSettleMerged: boolean;
  autoSettleInactive: boolean;
  autoSettleDays: number;
  autoSettleKeepPulls: boolean;
  snapShots: boolean;
  snapShotText: boolean;
  /** Global shortcuts, or a pair such as "Shift+Shift" for both keys. Empty is none. */
  snapShotKey: string;
  snapShotRegionKey: string;
  snapShotSound: "whoosh" | "click" | "off";
  snapShotFlash: boolean;
  devices: boolean;
  agentDevices: boolean;
  /** Machines whose devices are listed next to those of this computer. */
  deviceMachines: DeviceMachine[];
  streaming: "live" | "paragraph" | "turn";
  textProvider: "thread" | TextProvider | TextApiId;
  codexTextModel: string;
  claudeTextModel: string;
  generateTitles: boolean;
  suggestPrompts: boolean;
  titleInstructions: string;
  commitStyle: "repository" | "conventional" | "custom";
  commitInstructions: string;
  pullInstructions: string;
  /** Who writes review guides. `text` is whoever writes the other texts, with the same model. */
  guideProvider: "text" | TextProvider;
  guideModel: string;
  guideInstructions: string;
  worktreeFolder: string;
  worktreeFromRemote: boolean;
  worktreeSubmodules: "none" | "top-level" | "recursive";
  worktreeCleanup: boolean;
  /** Days without activity, and days since its threads settled. 0 turns a rule off. */
  worktreeCleanupDays: number;
  worktreeCleanupSettledDays: number;
  worktreeCleanupMerged: boolean;
  /** Where a thread works when nothing else is picked for it. */
  threadStart: ThreadStart["kind"];
  /** How the branch of a new worktree is named. The prefix belongs to `static`. */
  branchNaming: BranchNaming;
  branchInstructions: string;
  branchPrefix: string;
  /** Closing the window keeps the app and its agents running behind an icon. Only on Windows. */
  closeToTray: boolean;
  keepAwake: boolean;
  continueAfterRestart: boolean;
  resumeAfterLimits: boolean;
  snoozeAfterLimits: boolean;
  compactIdleThreads: boolean;
  autoUpdate: boolean;
  gitFetchSeconds: number;
  /** Count agents' sessions run outside the app, from the logs they keep. */
  outsideUsage: boolean;
  modelPrices: OwnPrices;
  /** Models the Usage page leaves out, by the ID they were used with. */
  usageHiddenModels: string[];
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
  terminalFontSize: 12,
  fontSmoothing: true,
  wordWrap: false,
  notificationMode: "off",
  alertsWhenNeeded: false,
  soundInFront: false,
  hiddenNavigationEntries: [],
  showHiddenFiles: true,
  showIgnoredFiles: true,
  hiddenPaths: [],
  fileNesting: true,
  fileNestingPatterns: defaultNesting,
  fileGroups: {},
  projectGrouping: true,
  projectGroupingRules: {},
  defaultActions: [],
  projectOrder: "updated_at",
  workingSection: true,
  sidebarRowLayout: defaultRowLayout,
  notifications: false,
  startSidebar: "auto",
  language: "system",
  timeFormat: "locale",
  reducedMotion: false,
  confirmUnpin: false,
  confirmArchive: false,
  confirmDelete: true,
  confirmTerminalClose: true,
  richComposer: true,
  terminalShell: "",
  terminalShells: [],
  sendShortcut: "enter",
  followUpBehavior: "steer",
  fileLinks: "dialog",
  resizeImages: true,
  skillsInSlashMenu: true,
  disabledSkills: [],
  onePasswordAccount: "",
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
  pullsOldestFirst: false,
  browserLinkTarget: "system",
  openIn: "",
  browserSearch: "duckduckgo",
  browserSearchUrl: "",
  browserSize: "fill",
  browserZoom: 100,
  browserScheme: "system",
  providerCheckSeconds: 300,
  addProjectFolder: "",
  defaultProvider: "last",
  defaultAccess: "full-access",
  codexModel: "",
  claudeModel: "",
  effort: "",
  favoriteModels: [],
  customModels: [],
  hiddenModels: [],
  modelOrder: [],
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
  snapShots: false,
  snapShotText: true,
  snapShotKey: "Shift+Shift",
  snapShotRegionKey: "Alt+Shift+S",
  snapShotSound: "whoosh",
  snapShotFlash: true,
  devices: false,
  agentDevices: false,
  deviceMachines: [],
  streaming: "live",
  textProvider: "thread",
  codexTextModel: "",
  claudeTextModel: "",
  generateTitles: true,
  suggestPrompts: true,
  titleInstructions: "",
  commitStyle: "repository",
  commitInstructions: "",
  pullInstructions: "",
  guideProvider: "text",
  guideModel: "",
  guideInstructions: "",
  worktreeFolder: "",
  worktreeFromRemote: false,
  worktreeSubmodules: "none",
  worktreeCleanup: false,
  worktreeCleanupDays: 30,
  worktreeCleanupSettledDays: 7,
  worktreeCleanupMerged: true,
  threadStart: "checkout",
  branchNaming: "static",
  branchInstructions: "",
  branchPrefix: "",
  closeToTray: false,
  keepAwake: true,
  continueAfterRestart: true,
  resumeAfterLimits: true,
  snoozeAfterLimits: true,
  compactIdleThreads: true,
  autoUpdate: true,
  gitFetchSeconds: 0,
  outsideUsage: true,
  modelPrices: {},
  usageHiddenModels: [],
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
  browserZoom: [30, 300],
  providerCheckSeconds: [0, 86400],
  autoSettleDays: [1, 90],
  worktreeCleanupDays: [0, 365],
  worktreeCleanupSettledDays: [0, 365],
  gitFetchSeconds: [0, 86400],
} as const;
export type NumericKey = keyof typeof ranges;
export type Scope = "device" | "project";
/** The settings a repository can suggest in `w.json`. Every value the user chose goes first. */
export type SharedPreferences = Partial<Pick<Preferences, "threadStart" | "worktreeSubmodules">>;
export const sharedKeys = new Set<keyof Preferences>(["threadStart", "worktreeSubmodules"]);
export type StoredPreferences = Record<Scope, Partial<Preferences>> & {
  policy?: Policy;
  /** What the project's `w.json` suggests. */
  shared?: SharedPreferences;
};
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
  "suggestPrompts",
  "titleInstructions",
  "commitStyle",
  "commitInstructions",
  "pullInstructions",
  "guideProvider",
  "guideModel",
  "guideInstructions",
  "worktreeFromRemote",
  "worktreeSubmodules",
  "worktreeCleanup",
  "worktreeCleanupDays",
  "worktreeCleanupSettledDays",
  "worktreeCleanupMerged",
  "threadStart",
  "branchNaming",
  "branchInstructions",
  "branchPrefix",
  "disabledSkills",
  "hiddenPaths",
  "bindings",
]);
/** Small, fast models for titles and other short texts, as T3 Code picks them. */
export const textModels = {
  codex: "gpt-6-luna",
  claude: "claude-haiku-5-5",
};
/** The providers that can be asked for a short text without a thread or tools. */
export type TextProvider = keyof typeof textModels;
export const isTextProvider = (provider: Thread["provider"]): provider is TextProvider =>
  provider in textModels;
/** A text generator the user added under Settings → Providers. */
export type TextApiId = `api:${string}`;
export const isTextApi = (value: unknown): value is TextApiId =>
  typeof value === "string" && /^api:[0-9a-f-]{36}$/.test(value);
const modelKeys = { codex: "codexModel", claude: "claudeModel" } as const;
/** The model Settings names for new threads of a provider. Empty leaves it to the CLI. */
export const defaultModel = (
  prefs: Pick<Preferences, "codexModel" | "claudeModel">,
  provider: Thread["provider"],
) => (provider in modelKeys ? prefs[modelKeys[provider as keyof typeof modelKeys]] : "");
/** The prefix of branches the app names. Otherwise the model or the user's instructions pick one. */
export const branchPrefixOf = (prefs: Pick<Preferences, "branchNaming" | "branchPrefix">) =>
  prefs.branchNaming === "static" ? prefs.branchPrefix : "";
export const modelPattern = /^[\w][\w.:@/\[\]-]{0,199}$/;
/** What `op --account` takes. It can never be read as an option. */
export const accountPattern = /^[A-Za-z0-9][A-Za-z0-9._-]{0,252}$/;
/** Font names reach a style property, so quotes and separators never belong in one. */
export const fontPattern = /^[\p{L}\p{N}][\p{L}\p{N} ._-]{0,79}$/u;

/** Whether two setting values are equal, including the list and object settings. */
export const sameValue = (a: unknown, b: unknown) => JSON.stringify(a) === JSON.stringify(b);

export function resolvePreferences(stored: StoredPreferences, scope: Scope = "project"): Preferences {
  const { policy } = stored;
  const locked = managedValues(policy, true);
  const chosen = { ...managedValues(policy, false), ...stored.device, ...locked };
  if (scope === "device") return withinLimits({ ...defaults, ...chosen }, policy);
  const device = { ...defaults, ...stored.shared, ...chosen };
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
  const last = prefs.defaultProvider === "last";
  const provider = prefs.defaultProvider === "last" ? previous.provider : prefs.defaultProvider;
  const account = last ? previous.account : undefined;
  const reuse =
    prefs.reuseModel &&
    previous.provider === provider &&
    !prefs.hiddenModels.includes(modelKey({ provider, account }, previous.model));
  return {
    provider,
    ...(account && { account }),
    access: heldAccess(provider, prefs.defaultAccess),
    model: defaultModel(prefs, provider) || (reuse ? previous.model : ""),
    effort: prefs.effort || (reuse ? previous.effort : undefined),
    ...(reuse && { speed: previous.speed, ultracode: previous.ultracode }),
    tabs: prefs.reuseTabs ? previous.tabs : [],
    active: prefs.reuseTabs ? previous.active : "",
  };
}
