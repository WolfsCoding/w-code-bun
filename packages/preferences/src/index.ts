import { accountId, refOf, type AccountRef, type AccountEntry } from "@w-code/agents/accounts";
import type { ProviderLimits } from "@w-code/contracts";
import { modelKey, type CustomModel } from "@w-code/agents/ownModels";
import { profiles, type Profile } from "./background";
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

// Thread details follow T3 Code's threadDetailsItems. See licenses/t3code.txt.
export const detailLabels = {
  environment: "Environment",
  workspace: "Local checkout or worktree",
  openIn: "Open in editor",
  scripts: "Project scripts",
  branch: "Branch and pull request",
  gitActions: "Git actions",
  repositories: "Repositories",
  changes: "Changes",
  servers: "Servers",
  automations: "Automations",
  lineage: "Lineage",
  sideChats: "Side chats",
  tasks: "Agent tasks",
  usage: "Usage limits",
  context: "Context window",
  machineLoad: "Machine load",
} as const;
export type DetailId = keyof typeof detailLabels;
export const detailIds = Object.keys(detailLabels) as DetailId[];
export type DetailLayout = { order: DetailId[]; hidden: DetailId[] };
export type ModelChoice = AccountRef & { model: string; effort: Preferences["effort"] };
export type Preferences = {
  htmlPreviewWidth: "chat" | "wide" | "full";
  mathRenderingEnabled: boolean;
  environmentIdentificationMode: "artwork" | "dev-artwork" | "nightly-artwork" | "pill" | "none";
  threadDetails: DetailLayout;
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
  hostRequestNotificationsEnabled: boolean;
  usageLimitsShowUsed: boolean;
  confirmQuit: "direct" | "hold" | "double-click";
  telemetryTier: "off" | "minimal" | "full";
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
  showActivity: boolean;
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
  sideThreadOpenTarget: "panel" | "main";
  /** Where a click on a link to a file in a reply shows it. */
  fileLinks: "dialog" | "editor";
  resizeImages: boolean;
  skillsInSlashMenu: boolean;
  /** The account `op` reads from. Empty for its own default. */
  onePasswordAccount: string;
  openAtLastMessage: boolean;
  toolCalls: "showAll" | "hideSuccessful" | "hideAll" | "zen";
  /** Edits in a thread start with their diff open. */
  chatDiffs: boolean;
  announcements: "status" | "messages" | "everything";
  announceTitle: boolean;
  diffLayout: "auto" | "stacked" | "split";
  hideWhitespace: boolean;
  diffFiles: "expanded" | "collapsed";
  diffColors: "red-green" | "orange-blue";
  wrapDiff: boolean;
  proactivePanels: boolean;
  openPullsInApp: boolean;
  /** The order of the comments on a pull request. */
  pullsOldestFirst: boolean;
  agentBrowser: boolean;
  browserDefaultProfile: string;
  browserAutoShowFloatingPreview: boolean;
  browserRecordingFrameRate: 30 | 60;
  browserRecordingShowKeyPresses: boolean;
  browserRecordingShowMousePresses: boolean;
  /** Where a plain click on a link goes. Ctrl/Command always opens externally. */
  browserLinkTarget: "system" | "app";
  /** The editor files and projects open in. Empty takes the first one found. */
  openIn: string;
  browserSearch: SearchEngine | "custom";
  /** An address with %s in place of the words. */
  browserSearchUrl: string;
  /** New tab viewport (fill, preset or custom dimensions) and zoom in percent. */
  browserSize: string;
  browserZoom: number;
  browserScheme: Scheme;
  providerUpdateChecks: boolean;
  backgroundProfile: Profile;
  powerActiveSeconds: number;
  powerIdleSeconds: number;
  pauseWhenHostLocked: boolean;
  pauseWhenHostLowPower: boolean;
  pauseWhenClientLowPower: boolean;
  pauseWhenOnBattery: boolean;
  browserArtifactsAfterDays: number;
  logsAfterDays: number;
  agentFeedback: "off" | "on-request" | "auto";
  providerCheckSeconds: number;
  autoUpdateProviders: boolean;
  /** A project's explicit on/off choices by account ID. Absent IDs inherit the device. */
  providerOverrides: Record<string, boolean>;
  addProjectFolder: string;
  ghqCloneLayout: boolean;
  defaultAccount: string;
  fallbackModel: ModelChoice | null;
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
  textAccount: string;
  textEffort: Preferences["effort"];
  sourceControlModel: ModelChoice | TextApiId | null;
  codexTextModel: string;
  claudeTextModel: string;
  generateTitles: boolean;
  suggestPrompts: boolean;
  titleInstructions: string;
  defaultAutoPull: boolean;
  removeAgentCreditsOnMerge: boolean;
  pullRequestMergeMethod: "last" | "merge" | "squash" | "rebase";
  offeredSourceControlProviders: Record<string, boolean>;
  reviewGuidesEnabled: boolean;
  followChangeRequestTemplates: boolean;
  issueBindings: Record<string, { host: string; repository: string; account?: string }[]>;
  commitStyle: "repository" | "conventional" | "custom";
  commitInstructions: string;
  pullInstructions: string;
  /** Who writes review guides. `text` is whoever writes the other texts, with the same model. */
  guideProvider: "text" | TextProvider;
  guideAccount: string;
  guideEffort: Preferences["effort"];
  guideModel: string;
  guideInstructions: string;
  worktreeFolder: string;
  worktreeFromRemote: boolean;
  worktreeSubmodules: "none" | "top-level" | "recursive";
  worktreeCleanup: "inherit" | "off" | "custom";
  /** One below each minimum means off. Zero settled days means the next sweep. */
  worktreeAfterDays: number;
  worktreeSettledAfterDays: number;
  worktreeOnMerge: boolean;
  worktreeOnDelete: boolean;
  worktreeUnchanged: boolean;
  worktreeKeepWhen: "any-local-files" | "uncommitted-changes" | "tracked-changes";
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
  labsWarningAccepted: boolean;
  boringSidebarEnabled: boolean;
  threadGroupsEnabled: boolean;
  sidebarThreadGroupTint: boolean;
  broadcastMode: boolean;
  threadPopoutWindowsEnabled: boolean;
  guestSharingEnabled: boolean;
  workflowsEnabled: boolean;
  workflowSkippedRunsKept: number;
  backgroundCompactionEnabled: boolean;
  fastWorktreeCheckout: boolean;
  deleteOldToolCalls: boolean;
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
  htmlPreviewWidth: "chat",
  mathRenderingEnabled: false,
  environmentIdentificationMode: "artwork",
  threadDetails: {
    order: detailIds,
    hidden: ["gitActions", "tasks", "usage", "context", "machineLoad"],
  },
  effortDisplay: "word",
  panelAnimations: 0,
  composerContext: false,
  interfaceFont: "",
  chatFontSize: 14,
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
  hostRequestNotificationsEnabled: true,
  usageLimitsShowUsed: false,
  confirmQuit: "hold",
  telemetryTier: "off",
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
  showActivity: true,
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
  sideThreadOpenTarget: "panel",
  fileLinks: "dialog",
  resizeImages: true,
  skillsInSlashMenu: true,
  onePasswordAccount: "",
  openAtLastMessage: false,
  toolCalls: "showAll",
  chatDiffs: false,
  announcements: "status",
  announceTitle: false,
  diffLayout: "stacked",
  hideWhitespace: true,
  diffFiles: "collapsed",
  diffColors: "red-green",
  wrapDiff: true,
  proactivePanels: false,
  openPullsInApp: true,
  pullsOldestFirst: false,
  agentBrowser: true,
  browserDefaultProfile: "",
  browserAutoShowFloatingPreview: true,
  browserRecordingFrameRate: 30,
  browserRecordingShowKeyPresses: false,
  browserRecordingShowMousePresses: false,
  browserLinkTarget: "system",
  openIn: "",
  browserSearch: "duckduckgo",
  browserSearchUrl: "",
  browserSize: "fill",
  browserZoom: 100,
  browserScheme: "system",
  providerUpdateChecks: true,
  backgroundProfile: "balanced",
  ...profiles.balanced,
  browserArtifactsAfterDays: 0,
  logsAfterDays: 0,
  agentFeedback: "on-request",
  autoUpdateProviders: false,
  providerOverrides: {},
  addProjectFolder: "",
  ghqCloneLayout: false,
  defaultAccount: "",
  fallbackModel: null,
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
  autoSettleMerged: true,
  autoSettleInactive: true,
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
  streaming: "paragraph",
  textProvider: "codex",
  textAccount: "",
  textEffort: "low",
  sourceControlModel: null,
  codexTextModel: "",
  claudeTextModel: "",
  generateTitles: true,
  suggestPrompts: true,
  titleInstructions: "",
  defaultAutoPull: false,
  removeAgentCreditsOnMerge: false,
  pullRequestMergeMethod: "last",
  offeredSourceControlProviders: {},
  reviewGuidesEnabled: false,
  followChangeRequestTemplates: true,
  issueBindings: {},
  commitStyle: "repository",
  commitInstructions: "",
  pullInstructions: "",
  guideProvider: "text",
  guideAccount: "",
  guideEffort: "",
  guideModel: "",
  guideInstructions: "",
  worktreeFolder: "",
  worktreeFromRemote: true,
  worktreeSubmodules: "recursive",
  worktreeCleanup: "inherit",
  worktreeAfterDays: 0,
  worktreeSettledAfterDays: -1,
  worktreeOnMerge: false,
  worktreeOnDelete: false,
  worktreeUnchanged: false,
  worktreeKeepWhen: "uncommitted-changes",
  threadStart: "checkout",
  branchNaming: "static",
  branchInstructions: "",
  branchPrefix: "w",
  closeToTray: false,
  keepAwake: true,
  continueAfterRestart: true,
  resumeAfterLimits: false,
  snoozeAfterLimits: false,
  compactIdleThreads: true,
  autoUpdate: true,
  outsideUsage: true,
  modelPrices: {},
  usageHiddenModels: [],
  labsWarningAccepted: false,
  boringSidebarEnabled: false,
  threadGroupsEnabled: false,
  sidebarThreadGroupTint: false,
  broadcastMode: false,
  threadPopoutWindowsEnabled: false,
  guestSharingEnabled: false,
  workflowsEnabled: false,
  workflowSkippedRunsKept: 500,
  backgroundCompactionEnabled: false,
  fastWorktreeCheckout: false,
  deleteOldToolCalls: false,
  twoLineFolderRows: false,
  bindings: {},
};
/** Inclusive bounds of the numeric settings, shared by the controls and the host. */
export const ranges = {
  workflowSkippedRunsKept: [0, 10000],
  contrast: [50, 200],
  glassOpacity: [40, 100],
  panelAnimations: [0, 400],
  chatFontSize: [11, 24],
  promptFontSize: [11, 24],
  fontSize: [10, 24],
  terminalFontSize: [8, 24],
  browserZoom: [25, 500],
  powerActiveSeconds: [5, 86400],
  powerIdleSeconds: [5, 86400],
  browserArtifactsAfterDays: [0, 3650],
  logsAfterDays: [0, 3650],
  providerCheckSeconds: [0, 86400],
  autoSettleDays: [1, 90],
  worktreeAfterDays: [0, 3650],
  worktreeSettledAfterDays: [-1, 3650],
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
/** Labs switches that follow the server running the work. */
export const serverLabs = [
  "threadGroupsEnabled",
  "guestSharingEnabled",
  "workflowsEnabled",
  "workflowSkippedRunsKept",
  "backgroundCompactionEnabled",
  "fastWorktreeCheckout",
  "deleteOldToolCalls",
] as const satisfies readonly (keyof Preferences)[];
export type ServerLab = (typeof serverLabs)[number];
export type LabsPatch = Pick<PreferencePatch, ServerLab>;
export const worktreeRules = [
  "worktreeAfterDays",
  "worktreeSettledAfterDays",
  "worktreeOnMerge",
  "worktreeOnDelete",
  "worktreeUnchanged",
  "worktreeKeepWhen",
] as const;
export const projectKeys = new Set<keyof Preferences>([
  "agentDevices",
  "agentBrowser",
  "providerOverrides",
  "defaultProvider",
  "defaultAccount",
  "streaming",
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
  "textAccount",
  "textEffort",
  "sourceControlModel",
  "codexTextModel",
  "claudeTextModel",
  "generateTitles",
  "suggestPrompts",
  "titleInstructions",
  "defaultAutoPull",
  "removeAgentCreditsOnMerge",
  "pullRequestMergeMethod",
  "followChangeRequestTemplates",
  "commitStyle",
  "commitInstructions",
  "pullInstructions",
  "guideProvider",
  "guideAccount",
  "guideEffort",
  "guideModel",
  "guideInstructions",
  "worktreeFromRemote",
  "worktreeSubmodules",
  "worktreeCleanup",
  ...worktreeRules,
  "threadStart",
  "branchNaming",
  "branchInstructions",
  "branchPrefix",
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
  // A separate diff preference wins over the workbench-wide wrap setting.
  if (chosen.wrapDiff === undefined && chosen.wordWrap !== undefined) chosen.wrapDiff = chosen.wordWrap;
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
  // Custom rules start as a snapshot of this checkout's effective settings.
  if (scope === "project" && Object.hasOwn(patch, "worktreeCleanup")) {
    const current = resolvePreferences(stored);
    for (const key of worktreeRules) {
      if (patch.worktreeCleanup === "custom") {
        const from = current.worktreeCleanup === "off" && key !== "worktreeKeepWhen" ? defaults : current;
        Object.assign(next, { [key]: from[key] });
      } else delete next[key];
    }
  }
  for (const key of Object.keys(patch) as (keyof Preferences)[]) {
    const value = patch[key];
    if (key === "customThemes") next[key] = mergeThemes(next[key] ?? {}, patch[key] ?? {});
    else if (value === null) delete next[key];
    else Object.assign(next, { [key]: value });
  }
  return { ...stored, [scope]: next };
}

type Availability = {
  limits: readonly ProviderLimits[];
  accounts: readonly Pick<AccountEntry, "id" | "provider" | "enabled" | "installed">[];
  now?: number;
};

export function automaticAccount(prefs: Preferences, accounts: Availability["accounts"]) {
  const available = accounts.find((a) => (prefs.providerOverrides[a.id] ?? a.enabled) && a.installed);
  return available && refOf(available);
}

// Usage windows can cover a whole account, a single model or a family of models.
export function exhausted(
  ref: AccountRef & { model: string },
  { limits, now = Date.now() }: Availability,
) {
  const report = limits.find((item) => accountId(item) === accountId(ref));
  if (!report || !("windows" in report)) return false;
  const slug = (name: string) => name.toLowerCase().replace(/[^a-z0-9]/g, "");
  const model = slug(ref.model);
  return report.windows.some(({ label, usedPercent, resetsAt }) => {
    if (usedPercent < 100 || (resetsAt !== undefined && resetsAt <= now)) return false;
    const [, scope] = label.split(" · ");
    if (ref.provider === "antigravity") return !model || (model.startsWith("gemini") ? !scope : !!scope);
    if (scope) return model.includes(slug(scope));
    if (ref.provider === "claude" && !/^(Session|Weekly|Monthly)$/i.test(label))
      return model.includes(slug(label));
    return true;
  });
}

export function freshThreadDefaults(previous: Thread, prefs: Preferences, availability?: Availability) {
  const automatic = availability && automaticAccount(prefs, availability.accounts);
  const { provider, account } =
    prefs.defaultProvider === "last"
      ? (automatic ?? previous)
      : { provider: prefs.defaultProvider, account: prefs.defaultAccount || undefined };
  const reuse =
    prefs.reuseModel &&
    previous.provider === provider &&
    previous.account === account &&
    !prefs.hiddenModels.includes(modelKey({ provider, account }, previous.model));
  const model = defaultModel(prefs, provider) || (reuse ? previous.model : "");
  const fallback = prefs.fallbackModel;
  const tabs = {
    tabs: prefs.reuseTabs ? previous.tabs : [],
    active: prefs.reuseTabs ? previous.active : "",
  };
  if (
    fallback &&
    availability &&
    exhausted({ provider, account, model }, availability) &&
    availability.accounts.some(
      (a) =>
        a.id === accountId(fallback) &&
        a.provider === fallback.provider &&
        (prefs.providerOverrides[a.id] ?? a.enabled) &&
        a.installed,
    ) &&
    !prefs.hiddenModels.includes(modelKey(fallback, fallback.model)) &&
    !exhausted(fallback, availability)
  )
    return {
      ...tabs,
      ...fallback,
      effort: fallback.effort || undefined,
      access: heldAccess(fallback.provider, prefs.defaultAccess),
    };
  return {
    ...tabs,
    provider,
    ...(account && { account }),
    access: heldAccess(provider, prefs.defaultAccess),
    model,
    effort: prefs.effort || (reuse ? previous.effort : undefined),
    ...(reuse && { speed: previous.speed, ultracode: previous.ultracode }),
  };
}
