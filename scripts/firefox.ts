import { Database } from "bun:sqlite";
import { mkdirSync } from "node:fs";
import { join } from "node:path";

/** Makes up a Firefox folder, so nothing here ever reads a real one. Returns its profile. */
export function firefoxFixture(root: string) {
  const profile = join(root, "Profiles", "abc.default");
  mkdirSync(profile, { recursive: true });
  const ini = `[Install1]\nDefault=Profiles/abc.default\n\n[Profile1]\nName=empty\nIsRelative=1\nPath=Profiles/none\n
[Profile0]\nName=default\nIsRelative=1\nPath=Profiles/abc.default\n`;
  const db = new Database(join(profile, "cookies.sqlite"));
  db.run("PRAGMA user_version = 16");
  db.run(
    "CREATE TABLE moz_cookies(id INTEGER PRIMARY KEY, originAttributes TEXT, name TEXT, value TEXT, host TEXT, path TEXT, expiry INTEGER, isSecure INTEGER, isHttpOnly INTEGER, sameSite INTEGER)",
  );
  const add = db.query("INSERT INTO moz_cookies VALUES (NULL,?,?,?,?,'/',?,?,?,?)");
  const later = Date.now() + 86400_000;
  add.run("", "session", "signed-in", "127.0.0.1", later, 0, 1, 1);
  add.run("^userContextId=1", "session", "other-container", "127.0.0.1", later, 0, 1, 1);
  add.run("", "a", "1", ".accounts.example.co.uk", later, 1, 1, 0);
  add.run("", "b", "2", "example.co.uk", later, 1, 0, 2);
  add.run("", "c", "3", "www.bank.example", later, 1, 1, 1);
  // Firefox keeps a write-ahead log, which goes away when it closes.
  db.run("PRAGMA journal_mode = WAL");
  db.close();
  return Bun.write(join(root, "profiles.ini"), ini).then(() => profile);
}
