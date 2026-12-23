import type { Database } from "bun:sqlite";

/**
 * Whether the setup page is still to be shown. Create it before anything else touches the
 * database: only a profile without a single table is a new one. Every other profile was used by
 * a build that had no setup page, and its owner never sees it unasked.
 */
export function setupMark(db: Database) {
  const isNew = !db.query("SELECT 1 FROM sqlite_master").get();
  db.run("CREATE TABLE IF NOT EXISTS setup(id INTEGER PRIMARY KEY CHECK (id=1), done INTEGER NOT NULL)");
  db.run("INSERT OR IGNORE INTO setup VALUES (1,?)", [isNew ? 0 : 1]);
  const done = db.query<{ done: number }, []>("SELECT done FROM setup");
  return {
    get pending() {
      return !done.get()?.done;
    },
    finish() {
      db.run("UPDATE setup SET done=1");
    },
  };
}
