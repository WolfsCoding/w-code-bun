import type { Database } from "bun:sqlite";

/**
 * The start of each list as the service gave it last, which its page shows until the service answers
 * again. `place` is what the list was read for. Only its latest filters are kept.
 */
export function lastLists(db: Database) {
  db.run(`CREATE TABLE IF NOT EXISTS lastLists(
    kind TEXT NOT NULL, place TEXT NOT NULL, filters TEXT NOT NULL, page TEXT NOT NULL,
    PRIMARY KEY(kind,place))`);
  const save = db.query("INSERT OR REPLACE INTO lastLists VALUES (?,?,?,?)");
  const find = db.query<{ page: string }, [string, string, string]>(
    "SELECT page FROM lastLists WHERE kind=? AND place=? AND filters=?",
  );
  return <Page extends { next: string | null }>(kind: "issues" | "pulls") => ({
    keep(place: string, filters: object, page: Page) {
      save.run(kind, place, JSON.stringify(filters), JSON.stringify(page));
      return page;
    },
    /** It cannot be continued, since its cursor may be weeks old. */
    read(place: string, filters: object): Page | null {
      const found = find.get(kind, place, JSON.stringify(filters));
      return found && { ...JSON.parse(found.page), next: null };
    },
  });
}
