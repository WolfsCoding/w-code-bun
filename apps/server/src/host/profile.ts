import { Context, Effect, Layer, Schema } from "effect";
import { realpathSync, statSync } from "node:fs";
import { isAbsolute, join, relative, sep } from "node:path";
import { resolvePreferences } from "@w-code/preferences";
import { pruneOldTools } from "../threads/retention";
import { projectStore } from "../projects/projects";
import { frameStore } from "../pages/frames";
import type { HostOptions } from "../index";
import { Database } from "bun:sqlite";
import { projectConfigs } from "../projects/projectConfig";
import { preferenceStore } from "../system/preferences";
import { usageLedger } from "../usage/usage";
import { setupMark } from "../projects/setup";
import { openVsx } from "@w-code/themes/openVsx";

export function assetPath(dir: string, path: string) {
  const resolved = realpathSync(join(dir, path));
  const rel = relative(dir, resolved);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(resolved).isFile())
    throw Error("Invalid asset");
  return resolved;
}

export class ProfileInUse extends Error {
  constructor() {
    super("W Code Bun is already running with this profile. Use the window that is open.");
  }
}
// Every host loads and saves the rows of all projects, so one process works on a database at
// a time. The operating system drops the lock when that process ends, however it ends.
const locks = new Map<string, { file: Database; hosts: number }>();
export function lockDatabase(database: string) {
  let lock = locks.get(database);
  if (!lock) {
    const file = new Database(database + ".lock", { create: true });
    try {
      file.run("BEGIN EXCLUSIVE");
    } catch {
      file.close();
      throw new ProfileInUse();
    }
    locks.set(database, (lock = { file, hosts: 0 }));
  }
  const held = lock;
  held.hosts++;
  return () => {
    if (--held.hosts) return;
    locks.delete(database);
    held.file.close();
  };
}

export function openDatabase(file: string) {
  const db = new Database(file, { create: true });
  try {
    // Only the first statement of a new file can choose it. An older file keeps its free pages.
    db.run("PRAGMA auto_vacuum=INCREMENTAL");
    // A power cut can take back the last moments, and never damages the file.
    db.run("PRAGMA journal_mode=WAL");
    db.run("PRAGMA synchronous=NORMAL");
    db.run("PRAGMA journal_size_limit=16777216");
    // A backup or another program that reads the file can hold it for a moment.
    db.run("PRAGMA busy_timeout=2000");
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export class HostConfig extends Context.Service<HostConfig, HostOptions>()("w-code/HostConfig") {}

class ProfileError extends Schema.TaggedError<ProfileError>()("ProfileError", {
  stage: Schema.Literals(["assets", "lock", "database", "stores"]),
  cause: Schema.Defect(),
}) {}

const open = <A>(stage: ProfileError["stage"], acquire: () => A) =>
  Effect.try({ try: acquire, catch: (cause) => new ProfileError({ stage, cause }) });

export class HostProfile extends Context.Service<
  HostProfile,
  {
    readonly db: Database;
    readonly assets: string;
  }
>()("w-code/HostProfile") {}

const profileLayer = Layer.effect(
  HostProfile,
  Effect.gen(function* () {
    const options = yield* HostConfig;
    const assets = yield* open("assets", () => {
      const dir = realpathSync(options.assets);
      assetPath(dir, "index.html");
      return dir;
    });
    // These finalizers run in reverse order, even if a later service fails to start.
    yield* Effect.acquireRelease(
      open("lock", () => lockDatabase(options.database)),
      (unlock) => Effect.sync(unlock),
    );
    const db = yield* Effect.acquireRelease(
      open("database", () => openDatabase(options.database)),
      (db) => Effect.sync(() => db.close()),
    );
    // A copy of a closed profile needs only the one file.
    yield* Effect.addFinalizer(() => Effect.sync(() => db.run("PRAGMA wal_checkpoint(TRUNCATE)")));
    return { db, assets };
  }),
);

const makeStores = Effect.gen(function* () {
  const options = yield* HostConfig;
  const { db } = yield* HostProfile;
  return yield* open("stores", () => {
    const setup = options.frontend === undefined ? setupMark(db) : undefined;
    const store = projectStore(db, options.frontend);
    const { policy } = options;
    const configs = projectConfigs(db);
    const preferences = preferenceStore(db, store.scope, options.frontend, policy, configs.settings);
    if (options.frontend === undefined && resolvePreferences(preferences.read()).deleteOldToolCalls) {
      // The first read populates a cache. Prune before any page can save stale rows back.
      try {
        pruneOldTools(db);
      } catch (error) {
        console.warn("Could not prune old tool calls", error);
      }
    }
    const themes = openVsx(options.themeRegistry);
    const ledger = usageLedger(db, options.frontend);
    const frames = frameStore(db);

    return { setup, store, configs, preferences, themes, ledger, frames };
  });
});

export class HostStores extends Context.Service<HostStores, Effect.Success<typeof makeStores>>()(
  "w-code/HostStores",
) {}

export const hostLayer = (options: HostOptions) =>
  Layer.effect(HostStores, makeStores).pipe(
    Layer.provideMerge(profileLayer),
    Layer.provideMerge(Layer.succeed(HostConfig, options)),
  );
