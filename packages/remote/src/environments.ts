import type { Database } from "bun:sqlite";
import type { MachinePreferences, Route } from "./types";

export function sameRoute(a: Route, b: Route) {
  return a.kind === b.kind && a.target === b.target;
}

/** The empty id refers to the local environment. Secrets stay in the OS credential store. */
export function environments(db: Database) {
  db.exec(`CREATE TABLE IF NOT EXISTS environmentPreferences(id TEXT PRIMARY KEY, data TEXT NOT NULL);
    CREATE TABLE IF NOT EXISTS environmentRoutes(id TEXT PRIMARY KEY, data TEXT NOT NULL)`);
  const read = db.query<{ data: string }, [string]>(
    "SELECT data FROM environmentPreferences WHERE id=?",
  );
  const get = (id: string): MachinePreferences & { balance?: boolean } =>
    JSON.parse(read.get(id)?.data ?? "{}");
  const routes = db.query<{ data: string }, [string]>("SELECT data FROM environmentRoutes WHERE id=?");
  const getRoutes = (row: Route & { id: string }): Route[] => {
    const saved = routes.get(row.id);
    return saved ? JSON.parse(saved.data) : [{ kind: row.kind, target: row.target }];
  };
  function setRoutes(id: string, next: Route[]) {
    if (!next.length) throw Error("Remove the environment to delete its last route.");
    db.run("INSERT OR REPLACE INTO environmentRoutes VALUES(?,?)", [id, JSON.stringify(next)]);
    db.run("UPDATE remoteMachines SET kind=?,target=? WHERE id=?", [next[0].kind, next[0].target, id]);
  }
  function save(id: string, patch: MachinePreferences & { balance?: boolean }) {
    const allowed: Record<string, unknown[]> = {
      weight: [0, 25, 50, 100],
      pulls: ["off", "read", "read-write"],
      pinned: [true, false],
      icon: ["desktop", "laptop", "server", "cloud"],
      disabled: [true, false],
      link: ["off", "read", "write", "full"],
      balance: [true, false],
    };
    for (const [key, value] of Object.entries(patch)) {
      if (
        key === "alias" &&
        id &&
        typeof value === "string" &&
        value.trim() &&
        value.length <= 80 &&
        !/[\p{Cc}\p{Cf}]/u.test(value)
      )
        continue;
      if (
        !Object.hasOwn(allowed, key) ||
        !allowed[key].includes(value) ||
        (id ? key === "balance" : !["weight", "pulls", "balance", "pinned", "icon"].includes(key))
      )
        throw Error("Invalid environment setting.");
    }
    db.run("INSERT OR REPLACE INTO environmentPreferences VALUES(?,?)", [
      id,
      JSON.stringify({ ...get(id), ...patch }),
    ]);
  }
  return {
    get,
    save,
    getRoutes,
    setRoutes,
    remove(id: string) {
      db.run("DELETE FROM environmentPreferences WHERE id=?", [id]);
      db.run("DELETE FROM environmentRoutes WHERE id=?", [id]);
    },
  };
}

export function sshAliases(config: string) {
  const aliases = new Set<string>();
  for (const line of config.split(/\r?\n/)) {
    const hosts = /^\s*Host(?:\s+|\s*=\s*)(.*)/i.exec(line.split("#")[0])?.[1];
    for (const alias of hosts?.split(/\s+/) ?? []) if (/^\w[\w.-]*$/.test(alias)) aliases.add(alias);
  }
  return [...aliases].sort();
}
