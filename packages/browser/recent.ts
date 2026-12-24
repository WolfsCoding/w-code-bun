import type { Database } from "bun:sqlite";
import { webAddress, type RecentPage } from "./types";

const kept = 50;
const shown = 8;

/** The pages last opened in any thread, for the start page. */
export function recentPages(db: Database) {
  db.run(
    "CREATE TABLE IF NOT EXISTS browserRecent(url TEXT PRIMARY KEY, title TEXT NOT NULL, at INTEGER NOT NULL)",
  );
  return {
    list: () =>
      db
        .query("SELECT url,title,at FROM browserRecent ORDER BY at DESC LIMIT ?")
        .all(shown) as RecentPage[],
    visit(url: string, title: string) {
      const address = webAddress(url);
      // An address with a name and password in it is nobody's business later on.
      if (!address || address.length > 2000 || new URL(address).username) return;
      db.run("INSERT OR REPLACE INTO browserRecent VALUES (?,?,?)", [address, title, Date.now()]);
      db.run(
        "DELETE FROM browserRecent WHERE url NOT IN (SELECT url FROM browserRecent ORDER BY at DESC LIMIT ?)",
        [kept],
      );
    },
    forget: (url: string) => void db.run("DELETE FROM browserRecent WHERE url=?", [url]),
  };
}
