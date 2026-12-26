import { Context, Effect, Layer } from "effect";
import { persist, syncResult, syncMethod } from "../threads/persistence";
import type { Database } from "bun:sqlite";
import { closeSync, fstatSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { join } from "node:path";
import { within } from "./worktreeCleanup";
import {
  configFile,
  parseProjectConfig,
  type ProjectAction,
  type ProjectConfig,
} from "@w-code/contracts/project";

const MAX_BYTES = 64 * 1024;

const read = Effect.fn("ProjectConfigs.readFile")(function* (root: string) {
  const path = join(root, configFile);
  const stat = yield* persist("config.stat", () => lstatSync(path, { throwIfNoEntry: false }));
  if (!stat) return { actions: [], ignored: [] } as ProjectConfig;
  return yield* Effect.acquireUseRelease(
    persist("config.open", () => {
      // The repository could point a link at something private.
      if (!stat.isFile()) throw Error("is not a regular file.");
      return openSync(path, "r");
    }),
    (file) =>
      persist("config.read", () => {
        if (fstatSync(file).size > MAX_BYTES) throw Error("is larger than 64 KB.");
        return parseProjectConfig(readFileSync(file, "utf8"));
      }),
    (file) => persist("config.close", () => closeSync(file)),
  ).pipe(
    Effect.orElseSucceed((error): ProjectConfig => ({
      actions: [],
      ignored: [],
      problem: configFile + " " + error.message,
    })),
  );
});

/** Everything the user is shown before allowing an action. The icon runs nothing. */
const contents = ({ name, command, ...action }: ProjectAction) =>
  JSON.stringify([
    name,
    command,
    action.runOnWorktreeCreate,
    action.async,
    action.runOnSettle,
    action.stopOnSettle,
    action.previewUrl,
    action.autoOpenPreview,
  ]);

/**
 * The actions a project shares through its repository. Whoever can change the repository can
 * change their commands, so each has to be allowed on this computer first, and again after any
 * change. What was allowed is kept in this profile, never in the project.
 */
function prepareConfigs(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS allowedActions(
    project TEXT NOT NULL, name TEXT NOT NULL, contents TEXT NOT NULL, PRIMARY KEY(project,name))`);
  const allowed = db.query<{ contents: string }, [string, string]>(
    "SELECT contents FROM allowedActions WHERE project=? AND name=?",
  );
  const allow = db.query("INSERT OR REPLACE INTO allowedActions VALUES (?,?,?)");
  const refuse = db.query("DELETE FROM allowedActions WHERE project=? AND name=?");
  return {
    read: Effect.fn("ProjectConfigs.read")(function* (root: string) {
      const config = yield* read(root);
      return yield* persist("config.allowed", (): ProjectConfig => ({
        ...config,
        actions: config.actions.map((action) => ({
          ...action,
          allowed: allowed.get(root, action.name)?.contents === contents(action),
        })),
      }));
    }),
    settings: (root: string) => Effect.map(read(root), (config) => config.settings),
    /** The sparse checkout patterns for new worktrees, or undefined to check out every file. */
    sparsePatterns: Effect.fn("ProjectConfigs.sparsePatterns")(function* (root: string) {
      const { sparsePatterns: path } = yield* read(root);
      if (path === undefined) return;
      return yield* persist("config.patterns", () => {
        try {
          const file = realpathSync(join(root, path));
          if (!within(realpathSync(root))(file)) throw Error("Outside the project");
          return readFileSync(file, "utf8");
        } catch {
          throw Error(
            `${configFile} names the sparse checkout file "${path}", which is not a file in the project.`,
          );
        }
      });
    }),
    /** Allows the actions exactly as the user saw them. */
    allow: Effect.fn("ProjectConfigs.allow")(function* (root: string, actions: ProjectAction[]) {
      const current = new Map(
        (yield* read(root)).actions.map((action) => [action.name, contents(action)]),
      );
      yield* persist("config.allow", () => {
        if (
          !Array.isArray(actions) ||
          actions.some((seen) => current.get(seen?.name) !== contents(seen))
        )
          throw Error(configFile + " changed in the meantime. Review its actions again.");
        db.transaction(() => {
          for (const action of actions) allow.run(root, action.name, contents(action));
        })();
      });
    }),
    refuse: (root: string, name: string) =>
      persist("config.refuse", () => refuse.run(root, name).changes > 0),
  };
}

export const makeProjectConfigs = (db: Database) => persist("config.prepare", () => prepareConfigs(db));

export class ProjectConfigs extends Context.Service<ProjectConfigs, ReturnType<typeof prepareConfigs>>()(
  "w-code/ProjectConfigs",
) {
  static layer = (db: Database) => Layer.effect(ProjectConfigs, makeProjectConfigs(db));
}

export function projectConfigs(db: Database) {
  const configs = syncResult(makeProjectConfigs(db));
  return {
    read: syncMethod(configs.read),
    settings: syncMethod(configs.settings),
    sparsePatterns: syncMethod(configs.sparsePatterns),
    allow: syncMethod(configs.allow),
    refuse: syncMethod(configs.refuse),
  };
}
