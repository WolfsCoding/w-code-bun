import { isAccess } from "@w-code/agents/access";
import { cliProviders, isProvider } from "@w-code/agents/providers";
import {
  presetSize,
  searchEngines,
  type SearchEngine,
} from "@w-code/browser/types";
import {
  defaults, detailIds,
  accountPattern,
  fontPattern,
  groupingRules,
  isTextApi,
  modelPattern,
  ranges,
  type Preferences,
} from ".";
import { validInstanceId } from "@w-code/agents/accounts";
import { validFileGroups } from "./fileGroups";
import { validMachines } from "@w-code/devices";
import { validBindings } from "./keymap";
import { validShellName, validShells } from "./shells";
import { languages, type Language } from "./languages";
import { validOwnPrices } from "./prices";
import { validRowLayout } from "./rowLayout";
import { validSnoozePresets } from "./snooze";
import { parseProjectActions } from "@w-code/contracts/project";
import { accelerator, isGlobalKey } from "@w-code/snapshots";
import { isCustomTheme, isThemeId } from "@w-code/themes";

const choices: { [K in keyof Preferences]?: readonly Preferences[K][] } = {
  backgroundProfile: ["balanced", "performance", "battery-saver"],
  agentFeedback: ["off", "on-request", "auto"],
  mode: ["dark", "light", "system"],
  browserLinkTarget: ["system", "app"],
  browserSearch: [...(Object.keys(searchEngines) as SearchEngine[]), "custom"],
  browserRecordingFrameRate: [30, 60],
  browserScheme: ["system", "light", "dark"],
  snapShotSound: ["whoosh", "click", "off"],
  chatWidth: ["comfortable", "wide", "full"],
  htmlPreviewWidth: ["chat", "wide", "full"],
  environmentIdentificationMode: ["artwork", "dev-artwork", "nightly-artwork", "pill", "none"],
  effortDisplay: ["word", "bars"],
  confirmQuit: ["direct", "hold", "double-click"],
  telemetryTier: ["off", "minimal", "full"],
  notificationMode: ["off", "notifications", "sound", "notifications-and-sound"],
  projectOrder: ["updated_at", "created_at", "manual"],
  startSidebar: ["auto", "open", "closed"],
  language: ["system", ...(Object.keys(languages) as Language[])],
  timeFormat: ["locale", "12-hour", "24-hour"],
  sendShortcut: ["enter", "mod-enter", "mod-enter-multiline"],
  followUpBehavior: ["steer", "queue"],
  sideThreadOpenTarget: ["panel", "main"],
  fileLinks: ["dialog", "editor"],
  toolCalls: ["showAll", "hideSuccessful", "hideAll", "zen"],
  announcements: ["status", "messages", "everything"],
  diffLayout: ["auto", "stacked", "split"],
  diffFiles: ["expanded", "collapsed"],
  diffColors: ["red-green", "orange-blue"],
  defaultProvider: ["last", ...cliProviders],
  effort: ["", "low", "medium", "high"],
  textEffort: ["", "low", "medium", "high"],
  streaming: ["live", "paragraph", "turn"],
  textProvider: ["thread", "codex", "claude"],
  pullRequestMergeMethod: ["last", "merge", "squash", "rebase"],
  guideEffort: ["", "low","medium","high"],
  guideProvider: ["text", "codex", "claude"],
  commitStyle: ["repository", "conventional", "custom"],
  worktreeSubmodules: ["none", "top-level", "recursive"],
  worktreeCleanup: ["inherit", "off", "custom"],
  worktreeKeepWhen: ["any-local-files", "uncommitted-changes", "tracked-changes"],
  threadStart: ["checkout", "worktree"],
  branchNaming: ["static", "semantic", "custom"],
};
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && !/[\0-\x1f\x7f]/.test(value);

const isModelKey = (key: unknown) =>
  typeof key === "string" &&
  // A model of an added account names the account after its provider.
  isProvider(/^(\w+)(?:@[\w-]{1,40})?:/.exec(key)?.[1]) &&
  modelPattern.test(key.slice(key.indexOf(":") + 1));
function isCustomModel(value: unknown) {
  if (!value || typeof value !== "object") return false;
  const { key, name, like, ...rest } = value as Record<string, unknown>;
  return (
    isModelKey(key) &&
    text(name, 100) &&
    name.trim() !== "" &&
    (like === undefined || (typeof like === "string" && modelPattern.test(like))) &&
    !Object.keys(rest).length
  );
}

export function validPreference(key: keyof Preferences, value: unknown) {
  if (key === "customThemes")
    return (
      !!value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      Object.entries(value).every(
        ([id, theme]) => isThemeId(id) && (theme === null || (isCustomTheme(theme) && theme.id === id)),
      )
    );
  if (value === null) return true;
  if (key === "textProvider" && isTextApi(value)) return true;
  if (choices[key]) return (choices[key] as readonly unknown[]).includes(value);
  if (key in ranges) {
    const [min, max] = ranges[key as keyof typeof ranges];
    return typeof value === "number" && Number.isInteger(value) && value >= min && value <= max;
  }
  switch (key) {
    case "defaultAccount":
    case "guideAccount":
    case "textAccount":
      return typeof value === "string" && /^[\w-]{0,40}$/.test(value);
    case "fallbackModel":
    case "sourceControlModel": {
      if (key === "sourceControlModel" && isTextApi(value)) return true;
      if (!value || typeof value !== "object" || Array.isArray(value)) return false;
      const { provider, account, model, effort, ...rest } = value as Record<string, unknown>;
      return (
        !Object.keys(rest).length &&
        isProvider(provider) &&
        cliProviders.includes(provider) &&
        (key === "fallbackModel" || provider === "codex" || provider === "claude") &&
        (account === undefined || (typeof account === "string" && /^[\w-]{1,40}$/.test(account))) &&
        typeof model === "string" &&
        (!model || modelPattern.test(model)) &&
        (choices.effort as readonly unknown[]).includes(effort)
      );
    }
    case "hiddenNavigationEntries":
      return (
        Array.isArray(value) &&
        value.length <= 3 &&
        value.every((id) => ["pullRequests", "issues", "usage"].includes(id))
      );
    case "hiddenPaths":
      return (
        Array.isArray(value) &&
        value.length <= 500 &&
        value.every((path) => text(path, 1000) && path !== "")
      );
    case "issueBindings":
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.values(value).every(
          (list) =>
            Array.isArray(list) &&
            list.length <= 200 &&
            list.every(
              (item) =>
                item &&
                Object.keys(item).every(k=>["account","host","repository"].includes(k)) &&
                (item.account===undefined|| (text(item.account,100)&&!!item.account)) &&
                text(item.host, 500) &&
                !!item.host &&
                text(item.repository, 500) &&
                !!item.repository,
            ),
        )
      );
    case "offeredSourceControlProviders":
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([id, enabled]) =>
            [
              "github",
              "origin",
              "gitlab",
              "gitcafe",
              "tanstack",
              "forgejo",
              "bitbucket",
              "bitbucketdc",
              "azure",
            ].includes(id) && typeof enabled === "boolean",
        )
      );
    case "providerOverrides":
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.keys(value).length <= 500 &&
        Object.entries(value).every(
          ([id, on]) => (isProvider(id) || validInstanceId(id)) && typeof on === "boolean",
        )
      );
    case "projectGroupingRules":
      return (
        !!value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(([id, rule]) => text(id, 4096) && groupingRules.includes(rule))
      );
    case "defaultActions":
      return !!parseProjectActions(value);
    case "fileGroups":
      return validFileGroups(value);
    case "favoriteModels":
      return Array.isArray(value) && value.length <= 200 && value.every(isModelKey);
    case "hiddenModels":
    case "modelOrder":
      return Array.isArray(value) && value.length <= 500 && value.every(isModelKey);
    case "customModels":
      return Array.isArray(value) && value.length <= 100 && value.every(isCustomModel);
    case "lightTheme":
    case "darkTheme":
      return isThemeId(value);
    case "defaultAccess":
      return isAccess(value);
    case "claudeModel":
    case "codexModel":
    case "claudeTextModel":
    case "codexTextModel":
    case "guideModel":
      return typeof value === "string" && (!value || modelPattern.test(value));
    case "interfaceFont":
    case "promptFont":
    case "codeFont":
    case "terminalFont":
      return typeof value === "string" && (!value || fontPattern.test(value));
    case "addProjectFolder":
    case "worktreeFolder":
      return text(value, 1000);
    case "browserDefaultProfile":
      return typeof value === "string" && (!value || /^[\da-f-]{36}$/.test(value));
    case "browserSize":
      return typeof value === "string" && (value === "fill" || !!presetSize(value));
    case "browserSearchUrl":
      // An unfinished template is saved as a draft. searchUrl falls back to DuckDuckGo.
      return text(value, 2048);
    case "onePasswordAccount":
      return typeof value === "string" && (!value || accountPattern.test(value));
    case "openIn":
      return typeof value === "string" && /^[a-z-]{0,40}$/.test(value);
    case "branchPrefix":
      return text(value, 100) && !/^-|\s/.test(value);
    case "branchInstructions":
    case "commitInstructions":
    case "pullInstructions":
    case "guideInstructions":
    case "titleInstructions":
    case "fileNestingPatterns":
      return typeof value === "string" && value.length <= 4000 && !/[^\P{Cc}\n\t]/u.test(value);
    case "snapShotKey":
      return isGlobalKey(value);
    case "snapShotRegionKey":
      return value === "" || (typeof value === "string" && !!accelerator(value));
    case "terminalShell":
      return value === "" || validShellName(value);
    case "terminalShells":
      return validShells(value);
    case "threadDetails": {
      if (!value || typeof value !== "object" || Object.keys(value).length !== 2) return false;
      const { order, hidden } = value as Preferences["threadDetails"];
      return (
        [order, hidden].every(
          (list) =>
            Array.isArray(list) &&
            list.length <= detailIds.length &&
            new Set(list).size === list.length &&
            list.every((id) => detailIds.includes(id)),
        ) && order.length === detailIds.length
      );
    }
    case "sidebarRowLayout":
      return validRowLayout(value);
    case "deviceMachines":
      return validMachines(value);
    case "snoozePresets":
      return validSnoozePresets(value);
    case "bindings":
      return validBindings(value);
    case "modelPrices":
      return validOwnPrices(value, modelPattern);
    case "usageHiddenModels":
      return Array.isArray(value) && value.length <= 500 && value.every((model) => text(model, 200));
    default:
      return typeof defaults[key] === "boolean" && typeof value === "boolean";
  }
}
