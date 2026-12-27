import type { Database } from "bun:sqlite";
import { lstatSync, mkdirSync, readFileSync, readdirSync } from "node:fs";
import { join } from "node:path";
import { parseTask, type TaskSettings } from "@w-code/tasks";

/** Declarative workflows share the editor's schema. Never evaluate a definition as host code. */
export function workflowFiles(db: Database, folder: string, now: () => number) {
  db.run(
    "CREATE TABLE IF NOT EXISTS workflowFiles(name TEXT PRIMARY KEY, task TEXT UNIQUE, source TEXT)",
  );
  const saved = db.query<{ name: string; task: string; source: string | null }, []>(
    "SELECT name, task, source FROM workflowFiles",
  );
  const write = db.query("INSERT OR REPLACE INTO workflowFiles VALUES(?,?,?)");
  const save = db.query("INSERT OR REPLACE INTO scheduledTasks(id,data,cursor) VALUES(?,?,?)");
  const disable = db.query(
    "UPDATE scheduledTasks SET data=json_set(data,'$.enabled',json('false')) WHERE id=?",
  );
  let previous = "";
  return function refresh() {
    try {
      mkdirSync(folder, { recursive: true, mode: 0o700 });
      if (!lstatSync(folder).isDirectory()) throw Error("Invalid workflows folder");
      const files = readdirSync(folder, { withFileTypes: true })
        .filter((entry) => entry.isFile() && /^[\w-][\w.-]*\.(jsonc?|ts)$/.test(entry.name))
        .map(({ name }) => {
          const path = join(folder, name);
          const info = lstatSync(path);
          return { name, path, modified: info.mtimeMs, size: info.isFile() ? info.size : Infinity };
        });
      const signature = JSON.stringify(files);
      if (previous === signature) return false;
      const known = new Map(saved.all().map((row) => [row.name, row]));
      let changed = false;
      db.transaction(() => {
        for (const { name, path, size } of files) {
          let settings: TaskSettings;
          try {
            if (size > 1024 * 1024) throw Error("Workflow exceeds 1 MiB");
            const text = readFileSync(path, "utf8").trim();
            const value = Bun.JSONC.parse(
              name.endsWith(".ts") ? text.replace(/^export\s+default\s+/, "").replace(/;$/, "") : text,
            );
            settings = parseTask(value);
            if (!settings.steps) throw Error("A workflow requires at least two steps");
            if (settings.schedule.kind === "webhook" && settings.schedule.signature)
              throw Error("Set up signed webhooks in the workflow editor");
          } catch (error) {
            console.warn("Could not load workflow", name, error);
            continue;
          }
          const source = JSON.stringify(settings);
          const old = known.get(name);
          known.delete(name);
          if (old?.source === source) continue;
          const task = old?.task ?? crypto.randomUUID();
          write.run(name, task, source);
          save.run(task, source, now());
          changed = true;
        }
        // Keep history, including work that has already started, when a file disappears.
        for (const { name, task, source } of known.values()) {
          if (source === null) continue;
          disable.run(task);
          write.run(name, task, null);
          changed = true;
        }
      })();
      previous = signature;
      return changed;
    } catch (error) {
      console.warn("Cannot read workflows folder", error);
      return false;
    }
  };
}
