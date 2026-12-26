import type { Database } from "bun:sqlite";
import type { Thread } from "@w-code/contracts";

/** The threads a host saved, of one project row or of all. */
export const savedThreads = (db: Database, project?: string) =>
  db
    .query<{ data: string }, [string | null]>(
      "SELECT data FROM threads WHERE ?1 IS NULL OR project=?1 ORDER BY project,position",
    )
    .all(project ?? null)
    .map(({ data }): Thread => JSON.parse(data));
