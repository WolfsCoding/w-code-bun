import type { Database } from "bun:sqlite";
import { realpathSync, statSync } from "node:fs";
import { basename, isAbsolute } from "node:path";

// Only the bundled desktop frontend receives this capability. A recent project
// opens in its own host. It never changes the workspace of an in-flight request.
export function projectNavigation(
  db: Database,
  root: string,
  activate?: (folder: string, newThread: boolean) => void,
) {
  return {
    async recentProjects() {
      if (!activate) return [];
      // INSERT OR REPLACE on persist gives the last active project the largest rowid.
      // Exclude custom frontend keys (JSON arrays) before inspecting thread counts.
      const rows = db
        .query<
          { root: string; count: number; createdAt: number | null; updatedAt: number | null },
          [string]
        >(
          `
        SELECT root, (SELECT count(*) FROM json_each(data, '$.threads')
          WHERE NOT json_extract(value, '$.settled')) AS count,
          (SELECT min(json_extract(value, '$.createdAt')) FROM json_each(data, '$.threads')) AS createdAt,
          (SELECT max(json_extract(value, '$.updated')) FROM json_each(data, '$.threads')) AS updatedAt
        FROM projects WHERE root <> ? AND substr(root,1,1) <> '['
        ORDER BY rowid DESC LIMIT 30
      `,
        )
        .all(root);
      return rows
        .filter((row) => isAbsolute(row.root))
        .map((row) => ({
          ...row,
          createdAt: row.createdAt ?? undefined,
          updatedAt: row.updatedAt ?? undefined,
          name: basename(row.root) || row.root,
        }));
    },
    async openRecent(folder: string, newThread: boolean) {
      if (
        !activate ||
        typeof folder !== "string" ||
        !isAbsolute(folder) ||
        typeof newThread !== "boolean" ||
        folder === root ||
        !db.query("SELECT 1 FROM projects WHERE root=?").get(folder)
      ) {
        throw Error("Unknown project");
      }
      if (realpathSync(folder) !== folder || !statSync(folder).isDirectory())
        throw Error("The project folder has moved. Open it again with Add Project.");
      activate(folder, newThread);
      return true;
    },
  };
}
