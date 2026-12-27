import type { Database } from "bun:sqlite";
import { collector } from "./telemetry";
import {
  applyPatch,
  defaults,
  projectKeys,
  worktreeRules,
  type Preferences,
  type PreferencePatch,
  type Scope,
  type SharedPreferences,
  type StoredPreferences,
} from "@w-code/preferences";
import { validPreference } from "@w-code/preferences/valid";
import { isLocked, type Policy } from "@w-code/policy";
import { maxCustomThemes } from "@w-code/themes";

// Older profiles had a master switch, implicit ages and no permission to delete ignored files.
type LegacyCleanup = Omit<PreferencePatch, "worktreeCleanup"> & {
  worktreeCleanup?: boolean | Preferences["worktreeCleanup"] | null;
  worktreeCleanupDays?: number;
  worktreeCleanupSettledDays?: number;
  worktreeCleanupMerged?: boolean;
};

function upgradeCleanup(input: PreferencePatch, project: boolean, device?: LegacyCleanup): PreferencePatch {
  if (
    typeof input.worktreeCleanup !== "boolean" &&
    !("worktreeCleanupDays" in input || "worktreeCleanupSettledDays" in input || "worktreeCleanupMerged" in input)
  )
    return input;
  const {
    worktreeCleanup: master,
    worktreeCleanupDays: inactive,
    worktreeCleanupSettledDays: settled,
    worktreeCleanupMerged: merged,
    ...rest
  } = input as LegacyCleanup;

  // A legacy client can send just one field. Leave its other rules untouched.
  if (!device && master === undefined)
    return {
      ...rest,
      ...(inactive !== undefined && { worktreeAfterDays: inactive }),
      ...(settled !== undefined && { worktreeSettledAfterDays: settled || -1 }),
      ...(merged !== undefined && { worktreeOnMerge: merged }),
    };

  const inherited = device?.worktreeCleanup ?? (
    !!device?.worktreeOnMerge || !!device?.worktreeAfterDays || (device?.worktreeSettledAfterDays ?? -1) >= 0
  );
  if (!(master ?? (project && inherited))) {
    if (project) return { ...rest, worktreeCleanup: "off" };
    if (device) return rest;
    return {
      ...rest,
      worktreeAfterDays: 0,
      worktreeSettledAfterDays: -1,
      worktreeOnMerge: false,
      worktreeUnchanged: false,
      worktreeOnDelete: false,
    };
  }
  const oldSettled = settled ?? device?.worktreeCleanupSettledDays;
  return {
    ...rest,
    ...(project && { worktreeCleanup: "custom" }),
    worktreeKeepWhen: "any-local-files",
    worktreeAfterDays: inactive ?? device?.worktreeCleanupDays ?? device?.worktreeAfterDays ?? 30,
    worktreeSettledAfterDays: oldSettled === 0 ? -1 : oldSettled ?? device?.worktreeSettledAfterDays ?? 7,
    worktreeOnMerge: merged ?? device?.worktreeCleanupMerged ?? device?.worktreeOnMerge ?? true,
    worktreeUnchanged: false,
    worktreeOnDelete: false,
  };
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
  // An opt-in to local counts or a different collector never authorizes a new destination.
  const origin = collector()?.origin;
  const consent = "telemetry:" + device;
  const read = (root?: string): StoredPreferences => {
    const raw = stored(device);
    delete raw.language;
    const local = upgradeCleanup(raw, false, {});
    if (origin && local.telemetryTier && stored(consent).origin !== origin) local.telemetryTier = "off";
    return {
      device: local as Partial<Preferences>,
      project: root === undefined
        ? {}
        : upgradeCleanup(stored(project(root)), true, raw) as Partial<Preferences>,
      shared: root === undefined ? undefined : shared?.(root),
      policy,
    };
  };
  /** `root` is the folder of the project a project-scoped patch overrides. */
  const update = db.transaction((target: Scope, patch: PreferencePatch, root?: string, mirror?: (bindings: Preferences["bindings"]) => void) => {
    if (
      (target !== "device" && target !== "project") ||
      (target === "project" && root === undefined) ||
      !patch ||
      typeof patch !== "object" ||
      Array.isArray(patch)
    )
      throw Error("Invalid preference scope");
    patch = upgradeCleanup(patch, target === "project");
    for (const key of Object.keys(patch) as (keyof Preferences)[]) {
      if (
        !Object.hasOwn(defaults, key) ||
        (target === "device" && key === "worktreeCleanup") ||
        (target === "project" && !projectKeys.has(key)) ||
        !validPreference(key, patch[key])
      )
        throw Error("Invalid preference: " + key);
      if (isLocked(policy, key) ||
          (isLocked(policy, "worktreeCleanup") && worktreeRules.some((rule) => rule === key)))
        throw Error(policy!.organization + " manages this setting.");
    }
    const next = applyPatch(read(root), target, patch);
    if (target === "project" && next.project.worktreeCleanup !== "custom" &&
        worktreeRules.some((key) => Object.hasOwn(patch, key) && patch[key] !== null))
      throw Error("Choose custom worktree cleanup before setting project rules.");
    if (Object.keys(next.device.customThemes ?? {}).length > maxCustomThemes)
      throw Error(`You can keep up to ${maxCustomThemes} custom themes. Remove one first.`);
    save.run(target === "device" ? device : project(root!), JSON.stringify(next[target]));
    if (target === "device" && Object.hasOwn(patch, "telemetryTier"))
      save.run(consent, JSON.stringify(patch.telemetryTier === "off" ? {} : { origin }));
    if (target === "device" && Object.hasOwn(patch, "bindings")) mirror?.(next.device.bindings ?? {});
  });
  return { read, update };
}
