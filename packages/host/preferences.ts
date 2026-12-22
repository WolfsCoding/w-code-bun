import type { Database } from "bun:sqlite";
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

function valid(key: keyof Preferences, value: unknown) {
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
    case "darkTheme":
      return value === "midnight" || value === "dark";
    case "mode":
      return value === "dark" || value === "light" || value === "system";
    case "defaultProvider":
      return value === "last" || value === "codex" || value === "claude";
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
// `scope` names a project folder the way its saved threads are keyed.
export function preferenceStore(db: Database, scope: (root: string) => string, frontend?: string) {
  const device = frontend === undefined ? "device" : JSON.stringify(["custom", frontend]);
  const project = (root: string) => JSON.stringify(["project", scope(root)]);
  db.run("CREATE TABLE IF NOT EXISTS preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM preferences WHERE scope=?");
  const save = db.query("INSERT OR REPLACE INTO preferences VALUES (?,?)");
  const stored = (key: string) => JSON.parse(load.get(key)?.data ?? "{}");
  const read = (root?: string): StoredPreferences => ({
    device: stored(device),
    project: root === undefined ? {} : stored(project(root)),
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
        !valid(key, patch[key])
      )
        throw Error("Invalid preference: " + key);
    }
    const next = applyPatch(read(root), target, patch);
    save.run(target === "device" ? device : project(root!), JSON.stringify(next[target]));
  });
  return { read, update };
}
