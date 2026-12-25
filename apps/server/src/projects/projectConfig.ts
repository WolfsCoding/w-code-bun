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

function read(root: string): ProjectConfig {
  const path = join(root, configFile);
  const stat = lstatSync(path, { throwIfNoEntry: false });
  if (!stat) return { actions: [], ignored: [] };
  try {
    // The file belongs to the repository, which could point a link at something private.
    if (!stat.isFile()) throw Error("is not a regular file.");
    const file = openSync(path, "r");
    try {
      if (fstatSync(file).size > MAX_BYTES) throw Error("is larger than 64 KB.");
      return parseProjectConfig(readFileSync(file, "utf8"));
    } finally {
      closeSync(file);
    }
  } catch (error) {
    return { actions: [], ignored: [], problem: configFile + " " + (error as Error).message };
  }
}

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
export function projectConfigs(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS allowedActions(
    project TEXT NOT NULL, name TEXT NOT NULL, contents TEXT NOT NULL, PRIMARY KEY(project,name))`);
  const allowed = db.query<{ contents: string }, [string, string]>(
    "SELECT contents FROM allowedActions WHERE project=? AND name=?",
  );
  const allow = db.query("INSERT OR REPLACE INTO allowedActions VALUES (?,?,?)");
  const refuse = db.query("DELETE FROM allowedActions WHERE project=? AND name=?");
  return {
    read(root: string): ProjectConfig {
      const config = read(root);
      return {
        ...config,
        actions: config.actions.map((action) => ({
          ...action,
          allowed: allowed.get(root, action.name)?.contents === contents(action),
        })),
      };
    },
    settings: (root: string) => read(root).settings,
    /** The sparse checkout patterns for new worktrees, or undefined to check out every file. */
    sparsePatterns(root: string) {
      const { sparsePatterns: path } = read(root);
      if (path === undefined) return;
      try {
        const file = realpathSync(join(root, path));
        if (!within(realpathSync(root))(file)) throw Error("Outside the project");
        return readFileSync(file, "utf8");
      } catch {
        throw Error(
          `${configFile} names the sparse checkout file "${path}", which is not a file in the project.`,
        );
      }
    },
    /** Allows the actions exactly as the user saw them. */
    allow(root: string, actions: ProjectAction[]) {
      const current = new Map(read(root).actions.map((action) => [action.name, contents(action)]));
      if (!Array.isArray(actions) || actions.some((seen) => current.get(seen?.name) !== contents(seen)))
        throw Error(configFile + " changed in the meantime. Review its actions again.");
      db.transaction(() => {
        for (const action of actions) allow.run(root, action.name, contents(action));
      })();
    },
    refuse: (root: string, name: string) => refuse.run(root, name).changes > 0,
  };
}
