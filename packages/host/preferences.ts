import type { Database } from "bun:sqlite";
import { isAccess } from "../agents/access";
import {
  applyPatch,
  commands,
  defaults,
  modelPattern,
  projectKeys,
  type Preferences,
  type PreferencePatch,
  type Scope,
  type StoredPreferences,
} from "../preferences";
import { isCustomTheme, isThemeId, maxCustomThemes } from "../themes";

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
  switch (key) {
    case "notificationMode":
      return (
        value === "off" ||
        value === "notifications" ||
        value === "sound" ||
        value === "notifications-and-sound"
      );
    case "hiddenNavigationEntries":
      return (
        Array.isArray(value) &&
        value.length <= 3 &&
        value.every((id) => ["pullRequests", "issues", "usage"].includes(id))
      );
    case "projectOrder":
      return value === "updated_at" || value === "created_at" || value === "manual";
    case "startSidebar":
      return value === "auto" || value === "open" || value === "closed";
    case "lightTheme":
    case "darkTheme":
      return isThemeId(value);
    case "mode":
      return value === "dark" || value === "light" || value === "system";
    case "defaultProvider":
      return value === "last" || value === "codex" || value === "claude";
    case "defaultAccess":
      return isAccess(value);
    case "effort":
      return value === "" || value === "low" || value === "medium" || value === "high";
    case "sendShortcut":
      return value === "enter" || value === "mod-enter" || value === "mod-enter-multiline";
    case "diffColors":
      return value === "red-green" || value === "orange-blue";
    case "fontSize":
    case "chatFontSize":
      return typeof value === "number" && Number.isInteger(value) && value >= 11 && value <= 24;
    case "claudeModel":
    case "codexModel":
      return typeof value === "string" && (!value || modelPattern.test(value));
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
