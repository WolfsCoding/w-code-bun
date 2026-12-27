import type { Database } from "bun:sqlite";
import { maxProfiles, profileName, type BrowserProfile } from "./types";

/** The names of the user's own profiles. Each has its cookies and storage in a folder. */
export function browserProfiles(db: Database) {
  db.run("CREATE TABLE IF NOT EXISTS browserProfiles(id TEXT PRIMARY KEY, name TEXT NOT NULL)");
  const list = () =>
    db.query("SELECT id,name FROM browserProfiles ORDER BY rowid").all() as BrowserProfile[];
  function named(name: string) {
    const clean = profileName(name);
    if (!clean) throw Error("Give the profile a name.");
    return clean;
  }
  return {
    list,
    has: (id: string) => list().some((profile) => profile.id === id),
    add(name: string) {
      if (list().length >= maxProfiles)
        throw Error(`There can be ${maxProfiles} profiles. Remove one first.`);
      const id = crypto.randomUUID();
      db.run("INSERT INTO browserProfiles VALUES (?,?)", [id, named(name)]);
      return id;
    },
    rename: (id: string, name: string) =>
      void db.run("UPDATE browserProfiles SET name=? WHERE id=?", [named(name), id]),
    remove: (id: string) => void db.run("DELETE FROM browserProfiles WHERE id=?", [id]),
  };
}
