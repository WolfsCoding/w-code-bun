import type { Database } from "bun:sqlite";
import { lstat, readdir, unlink } from "node:fs/promises";
import { basename, dirname, extname, join } from "node:path";
import type { MaintenanceReport } from "@w-code/contracts";
import type { CleanupReport } from "@w-code/contracts/worktree";
import type { Preferences } from "@w-code/preferences";

type Options = {
  db: Database;
  database: string;
  browser?: string;
  recording: (path: string) => boolean;
  settings: () => Pick<Preferences, "browserArtifactsAfterDays" | "logsAfterDays">;
  worktreesEnabled: () => boolean;
  worktrees: () => Promise<CleanupReport>;
};
type Entry = MaintenanceReport["entries"][number];
const DAY = 86400000;
const recordingName = /^Recording \d{4}-\d\d-\d\d \d\d-\d\d-\d\d\.(webm|mp4)$/;
const reason = (error: unknown) => (error instanceof Error ? error.message : String(error));

export function maintenance(options: Options) {
  const { db, database, browser, settings } = options;
  db.run("CREATE TABLE IF NOT EXISTS maintenance(id INTEGER PRIMARY KEY, report TEXT NOT NULL)");
  const load = db.query<{ report: string }, []>("SELECT report FROM maintenance WHERE id=1");
  const save = db.query("INSERT OR REPLACE INTO maintenance VALUES(1,?)");
  const previous = load.get();
  let report: MaintenanceReport | null = previous ? JSON.parse(previous.report) : null;
  let closed = false;
  let running: Promise<void> | undefined;
  let timer: ReturnType<typeof setTimeout> | undefined;
  const enabled = () => {
    const rules = settings();
    return !!(rules.browserArtifactsAfterDays || rules.logsAfterDays || options.worktreesEnabled());
  };
  function publish(next: MaintenanceReport) {
    if (closed) return;
    next.time = Date.now();
    save.run(JSON.stringify(next));
    report = next;
  }
  function includeTrees(trees: CleanupReport, record: (entry: Entry) => void) {
    for (const tree of trees.removed) record({ kind: "Worktrees", path: tree.root, result: "removed" });
    for (const tree of trees.kept)
      record({ kind: "Worktrees", path: tree.root, result: "kept", reason: tree.reason });
  }
  const sweep = async (manual: boolean) => {
    const rules = settings();
    const now = Date.now();
    const next: MaintenanceReport = { time: now, bytes: 0, removed: 0, kept: 0, failed: 0, entries: [] };
    function record(entry: Entry) {
      next[entry.result]++;
      if (entry.bytes) next.bytes += entry.bytes;
      if (next.entries.length < 100) next.entries.push(entry);
      else if (entry.result === "failed") {
        const i = next.entries.findLastIndex((e) => e.result !== "failed");
        if (i !== -1) next.entries[i] = entry;
      }
    }
    async function clean(
      kind: Entry["kind"],
      folder: string,
      match: (name: string) => boolean,
      key: keyof typeof rules,
    ) {
      const days = rules[key];
      if (!days) return;
      try {
        // Never follow a redirected recordings or logs folder, or any of its links.
        if (!(await lstat(folder)).isDirectory()) return;
        for (const name of await readdir(folder)) {
          if (closed) return;
          if (!match(name)) continue;
          const path = join(folder, name);
          try {
            const file = await lstat(path);
            if (!file.isFile()) continue;
            if (file.mtimeMs > now - days * DAY || options.recording(path)) {
              record({ kind, path, result: "kept", reason: "Still active or within retention period" });
              continue;
            }
            if (closed || settings()[key] !== days) return;
            await unlink(path);
            record({ kind, path, result: "removed", bytes: file.size });
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code !== "ENOENT")
              record({ kind, path, result: "failed", reason: reason(error) });
          }
        }
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT")
          record({ kind, path: folder, result: "failed", reason: reason(error) });
      }
    }
    if (browser)
      await clean(
        "Browser artifacts",
        browser + "-recordings",
        (name) => recordingName.test(name),
        "browserArtifactsAfterDays",
      );
    const old = basename(database, extname(database)) + ".jsonl.old";
    await clean(
      "Rotated logs",
      join(dirname(database), "logs"),
      (name) => name === old,
      "logsAfterDays",
    );
    // Worktrees have their own automatic schedule and safety checks.
    if (manual && !closed && options.worktreesEnabled()) {
      try {
        includeTrees(await options.worktrees(), record);
      } catch (error) {
        record({ kind: "Worktrees", path: "", result: "failed", reason: reason(error) });
      }
    }
    publish(next);
  };
  let manualRun = false;
  async function run(manual: boolean): Promise<void> {
    if (running) {
      if (!manual || manualRun) return running;
      await running;
      return run(true);
    }
    if (closed || !enabled()) return;
    manualRun = manual;
    running = sweep(manual).finally(() => {
      running = undefined;
    });
    return running;
  }
  function schedule(delay = 60000) {
    clearTimeout(timer);
    const rules = settings();
    if (closed || !(rules.logsAfterDays || rules.browserArtifactsAfterDays)) return;
    timer = setTimeout(
      () =>
        void run(false)
          .catch((error) => console.error("Cleanup failed", error))
          .finally(() => schedule(3600000)),
      delay,
    ).unref();
  }
  schedule();
  return {
    schedule,
    worktreeResult(trees: CleanupReport) {
      if ((manualRun && running) || (!trees.removed.length && !trees.kept.length)) return;
      const entries: Entry[] = [];
      includeTrees(trees, (entry) => {
        if (entries.length < 100) entries.push(entry);
      });
      publish({
        time: trees.time,
        removed: trees.removed.length,
        kept: trees.kept.length,
        failed: 0,
        bytes: 0,
        entries,
      });
    },
    async read(manual = false) {
      if (manual) await run(true);
      const pages = db.query<{ freelist_count: number }, []>("PRAGMA freelist_count").get()!;
      const size = db.query<{ page_size: number }, []>("PRAGMA page_size").get()!;
      return { enabled: enabled(), report, reclaimable: pages.freelist_count * size.page_size };
    },
    close() {
      closed = true;
      clearTimeout(timer);
      return running;
    },
  };
}
