import type { Database } from "bun:sqlite";
import { isAccess } from "@w-code/agents/access";
import { cliProviders, isProvider } from "@w-code/agents/providers";
import {
  presets,
  searchEngines,
  sizeKey,
  validSearchUrl,
  type SearchEngine,
} from "@w-code/browser/types";
import {
  applyPatch,
  defaults,
  accountPattern,
  fontPattern,
  groupingRules,
  isTextApi,
  modelPattern,
  projectKeys,
  ranges,
  type Preferences,
  type PreferencePatch,
  type Scope,
  type SharedPreferences,
  type StoredPreferences,
} from "@w-code/preferences";
import { isLocked, type Policy } from "@w-code/policy";
import { validFileGroups } from "@w-code/preferences/fileGroups";
import { validMachines } from "@w-code/devices";
import { validBindings } from "@w-code/preferences/keymap";
import { validShellName, validShells } from "@w-code/preferences/shells";
import { languages, type Language } from "@w-code/preferences/languages";
import { validOwnPrices } from "@w-code/preferences/prices";
import { validRowLayout } from "@w-code/preferences/rowLayout";
import { validSnoozePresets } from "@w-code/preferences/snooze";
import { parseProjectActions } from "@w-code/protocol/project";
import { accelerator, isGlobalKey } from "@w-code/snapshots";
import { isCustomTheme, isThemeId, maxCustomThemes } from "@w-code/themes";

const choices: { [K in keyof Preferences]?: readonly Preferences[K][] } = {
  mode: ["dark", "light", "system"],
  browserLinkTarget: ["system", "app"],
  browserSearch: [...(Object.keys(searchEngines) as SearchEngine[]), "custom"],
  browserSize: ["fill", ...Object.values(presets).map(sizeKey)],
  browserScheme: ["system", "light", "dark"],
  snapShotSound: ["whoosh", "click", "off"],
  chatWidth: ["comfortable", "wide", "full"],
  effortDisplay: ["word", "bars"],
  notificationMode: ["off", "notifications", "sound", "notifications-and-sound"],
  projectOrder: ["updated_at", "created_at", "manual"],
  startSidebar: ["auto", "open", "closed"],
  language: ["system", ...(Object.keys(languages) as Language[])],
  timeFormat: ["locale", "12-hour", "24-hour"],
  sendShortcut: ["enter", "mod-enter", "mod-enter-multiline"],
  followUpBehavior: ["steer", "queue"],
  toolCalls: ["showAll", "hideSuccessful", "hideAll", "zen"],
  announcements: ["status", "messages", "everything"],
  diffLayout: ["auto", "stacked", "split"],
  diffFiles: ["expanded", "collapsed"],
  diffColors: ["red-green", "orange-blue"],
  defaultProvider: ["last", ...cliProviders],
  effort: ["", "low", "medium", "high"],
  streaming: ["live", "paragraph", "turn"],
  textProvider: ["thread", "codex", "claude"],
  guideProvider: ["text", "codex", "claude"],
  commitStyle: ["repository", "conventional", "custom"],
  worktreeSubmodules: ["none", "top-level", "recursive"],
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
    case "hiddenNavigationEntries":
      return (
        Array.isArray(value) &&
        value.length <= 3 &&
        value.every((id) => ["pullRequests", "issues", "usage"].includes(id))
      );
    case "disabledSkills":
      return (
        Array.isArray(value) &&
        value.length <= 500 &&
        value.every((name) => text(name, 200) && name.trim() !== "")
      );
    case "hiddenPaths":
      return (
        Array.isArray(value) &&
        value.length <= 500 &&
        value.every((path) => text(path, 1000) && path !== "")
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
    case "browserSearchUrl":
      return text(value, 2000) && (!value || validSearchUrl(value));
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

// Only this host chooses the namespace. A custom frontend cannot address built-in preferences.
// `scope` names a project folder the way its saved threads are keyed.
export function preferenceStore(
  db: Database,
  scope: (root: string) => string,
  frontend?: string,
  policy?: Policy,
  shared?: (root: string) => SharedPreferences | undefined,
) {
  const device = frontend === undefined ? "device" : JSON.stringify(["custom", frontend]);
  const project = (root: string) => JSON.stringify(["project", scope(root)]);
  db.run("CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM preferences WHERE scope=?");
  const save = db.query("INSERT OR REPLACE INTO preferences VALUES (?,?)");
  const stored = (key: string) => JSON.parse(load.get(key)?.data ?? "{}");
  const read = (root?: string): StoredPreferences => ({
    device: stored(device),
    project: root === undefined ? {} : stored(project(root)),
    shared: root === undefined ? undefined : shared?.(root),
    policy,
  });
  /** `root` is the folder of the project a project-scoped patch overrides. */
  const update = db.transaction((target: Scope, patch: PreferencePatch, root?: string) => {
    if (
      (target !== "device" && target !== "project") ||
      (target === "project" && root === undefined) ||
      !patch ||
      typeof patch !== "object" ||
      Array.isArray(patch)
    )
      throw Error("Invalid preference scope");
    for (const key of Object.keys(patch) as (keyof Preferences)[]) {
      if (
        !Object.hasOwn(defaults, key) ||
        (target === "project" && !projectKeys.has(key)) ||
        !validPreference(key, patch[key])
      )
        throw Error("Invalid preference: " + key);
      if (isLocked(policy, key)) throw Error(policy!.organization + " manages this setting.");
    }
    const next = applyPatch(read(root), target, patch);
    if (Object.keys(next.device.customThemes ?? {}).length > maxCustomThemes)
      throw Error(`You can keep up to ${maxCustomThemes} custom themes. Remove one first.`);
    save.run(target === "device" ? device : project(root!), JSON.stringify(next[target]));
  });
  return { read, update };
}
