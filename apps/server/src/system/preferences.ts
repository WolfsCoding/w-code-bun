import type { Database } from "bun:sqlite";
import {
  applyPatch,
  defaults,
  projectKeys,
  type Preferences,
  type PreferencePatch,
  type Scope,
  type SharedPreferences,
  type StoredPreferences,
} from "@w-code/preferences";
import { validPreference } from "@w-code/preferences/valid";
import { isLocked, type Policy } from "@w-code/policy";
import { maxCustomThemes } from "@w-code/themes";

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
