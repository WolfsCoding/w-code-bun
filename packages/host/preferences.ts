import type { Database } from "bun:sqlite";
import { isAccess } from "../agents/access";
import {
  applyPatch,
  commands,
  defaults,
  fontPattern,
  modelPattern,
  projectKeys,
  ranges,
  type Preferences,
  type PreferencePatch,
  type Scope,
  type StoredPreferences,
} from "../preferences";
import { validSnoozePresets } from "../preferences/snooze";
import { isCustomTheme, isThemeId, maxCustomThemes } from "../themes";

const choices: { [K in keyof Preferences]?: readonly Preferences[K][] } = {
  mode: ["dark", "light", "system"],
  chatWidth: ["comfortable", "wide", "full"],
  effortDisplay: ["word", "bars"],
  notificationMode: ["off", "notifications", "sound", "notifications-and-sound"],
  projectOrder: ["updated_at", "created_at", "manual"],
  startSidebar: ["auto", "open", "closed"],
  timeFormat: ["locale", "12-hour", "24-hour"],
  sendShortcut: ["enter", "mod-enter", "mod-enter-multiline"],
  toolCalls: ["showAll", "hideSuccessful", "hideAll", "zen"],
  announcements: ["status", "messages", "everything"],
  diffLayout: ["auto", "stacked", "split"],
  diffFiles: ["expanded", "collapsed"],
  diffColors: ["red-green", "orange-blue"],
  defaultProvider: ["last", "codex", "claude"],
  effort: ["", "low", "medium", "high"],
  streaming: ["live", "paragraph", "turn"],
  worktreeSubmodules: ["none", "top-level", "recursive"],
};
const text = (value: unknown, limit: number): value is string =>
  typeof value === "string" && value.length <= limit && !/[\0-\x1f\x7f]/.test(value);

function valid(key: keyof Preferences, value: unknown) {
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
    case "lightTheme":
    case "darkTheme":
      return isThemeId(value);
    case "defaultAccess":
      return isAccess(value);
    case "claudeModel":
    case "codexModel":
      return typeof value === "string" && (!value || modelPattern.test(value));
    case "interfaceFont":
    case "promptFont":
    case "codeFont":
    case "terminalFont":
      return typeof value === "string" && (!value || fontPattern.test(value));
    case "addProjectFolder":
    case "worktreeFolder":
      return text(value, 1000);
    case "branchPrefix":
      return text(value, 100) && !/^-|\s/.test(value);
    case "snoozePresets":
      return validSnoozePresets(value);
    case "bindings":
      return (
        value &&
        typeof value === "object" &&
        !Array.isArray(value) &&
        Object.entries(value).every(
          ([id, chord]) =>
            Object.hasOwn(commands, id) && typeof chord === "string" && chord.length <= 40,
        )
      );
    default:
      return typeof defaults[key] === "boolean" && typeof value === "boolean";
  }
}

// Only this host chooses the namespace. A custom frontend cannot address built-in preferences.
export function preferenceStore(db: Database, root: string, stateKey: string) {
  const keys = {
    device: stateKey === root ? "device" : JSON.stringify(["custom", stateKey]),
    project: JSON.stringify(["project", stateKey]),
  };
  db.run("CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM preferences WHERE scope=?");
  const save = db.query("INSERT OR REPLACE INTO preferences VALUES (?,?)");
  const read = (): StoredPreferences => ({
    device: JSON.parse(load.get(keys.device)?.data ?? "{}"),
    project: JSON.parse(load.get(keys.project)?.data ?? "{}"),
  });
  const update = db.transaction((scope: Scope, patch: PreferencePatch) => {
    if (
      (scope !== "device" && scope !== "project") ||
      !patch ||
      typeof patch !== "object" ||
      Array.isArray(patch)
    )
      throw Error("Invalid preference scope");
    for (const key of Object.keys(patch) as (keyof Preferences)[]) {
      if (
        !Object.hasOwn(defaults, key) ||
        (scope === "project" && !projectKeys.has(key)) ||
        !valid(key, patch[key])
      )
        throw Error("Invalid preference: " + key);
    }
    const next = applyPatch(read(), scope, patch);
    if (Object.keys(next.device.customThemes ?? {}).length > maxCustomThemes)
      throw Error(`You can keep up to ${maxCustomThemes} custom themes. Remove one first.`);
    save.run(keys[scope], JSON.stringify(next[scope]));
    return next;
  });
  return { read, update };
}
