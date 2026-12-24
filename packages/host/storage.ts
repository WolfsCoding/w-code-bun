import type { Database } from "bun:sqlite";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";

export const storageParts = ["usage", "space", "log", "secrets", "temporary"] as const;
/** What the user can clear. Threads, drafts, settings and worktrees are none of these. */
export type StoragePart = (typeof storageParts)[number];
export type Storage = {
  folder: string;
  /** Attached files, and what the database holds of threads, drafts, turns, checkpoints and settings. */
  kept: number;
  /** The web view's cache, when it is in the profile. The web view keeps it in use and manages it. */
  window: number;
} & Record<StoragePart, { bytes: number; count: number }>;

const DAY = 24 * 60 * 60 * 1000;
/** Folders for a turn's images and for writing titles. The app deletes them unless it is ended first. */
const leftover = /^wcb-(images|text)-/;

async function sizeOf(path: string): Promise<number> {
  try {
    const { size } = await stat(path);
    return size;
  } catch {
    return 0; // Deleted since it was listed.
  }
}
async function folderSize(folder: string) {
  const entries = await readdir(folder, { withFileTypes: true, recursive: true }).catch(() => []);
  const sizes = entries.map((entry) =>
    entry.isFile() ? sizeOf(join(entry.parentPath, entry.name)) : 0,
  );
  return (await Promise.all(sizes)).reduce<number>((sum, size) => sum + size, 0);
}

type Options = {
  database: string;
  db: Database;
  logs?: { forget: () => void };
  log: { size: () => number; clear: () => void };
  /** Whether an agent is at work. */
  busy: () => boolean;
  temporary?: string;
};
export function storage({ database, db, logs, log, busy, temporary = tmpdir() }: Options) {
  const folder = dirname(database);
  const secrets = join(folder, "secrets");
  const pages = (name: "page_count" | "freelist_count" | "page_size") =>
    (db.query(`PRAGMA ${name}`).get() as Record<string, number>)[name];
  const tableSize = db.query<{ bytes: number | null }, [string]>(
    `SELECT sum(pgsize) bytes FROM dbstat WHERE aggregate=TRUE AND name IN
      (SELECT name FROM sqlite_schema WHERE tbl_name=?)`,
  );

  async function savedSecrets() {
    const names = await readdir(secrets).catch(() => []);
    return names.filter((name) => /^[0-9a-f]{32}$/.test(name)).map((name) => join(secrets, name));
  }
  /** A younger folder can belong to a turn that is running now, in this window or another. */
  async function leftovers() {
    const entries = await readdir(temporary, { withFileTypes: true }).catch(() => []);
    const old = entries.map(async (entry) => {
      if (!entry.isDirectory() || !leftover.test(entry.name)) return [];
      const path = join(temporary, entry.name);
      const made = await stat(path).catch(() => undefined);
      return made && Date.now() - made.mtimeMs > DAY ? [path] : [];
    });
    return (await Promise.all(old)).flat();
  }
  async function read(): Promise<Storage> {
    const [files, folders] = await Promise.all([savedSecrets(), leftovers()]);
    const sizes = async (paths: string[], size: (path: string) => Promise<number>) => ({
      bytes: (await Promise.all(paths.map(size))).reduce((sum, bytes) => sum + bytes, 0),
      count: paths.length,
    });
    const [secrets, temporary, window, attachments] = await Promise.all([
      sizes(files, sizeOf),
      sizes(folders, folderSize),
      folderSize(join(folder, "webview")),
      folderSize(join(folder, "attachments")),
    ]);
    const page = pages("page_size");
    const space = pages("freelist_count") * page;
    const count = logs ? db.query<{ n: number }, []>("SELECT count(*) n FROM logSessions").get()!.n : 0;
    // An empty table still has a page, which is nothing to clear.
    const tables = count ? ["logUsage", "logSessions", "logFiles"] : [];
    const usage = {
      bytes: tables.reduce((sum, table) => sum + (tableSize.get(table)?.bytes ?? 0), 0),
      count,
    };
    return {
      folder,
      kept: pages("page_count") * page - space - usage.bytes + attachments,
      window,
      usage,
      space: { bytes: space, count: 0 },
      log: { bytes: log.size(), count: 0 },
      secrets,
      temporary,
    };
  }
  return {
    read,
    async clear(part: unknown) {
      switch (part as StoragePart) {
        case "usage":
          logs?.forget();
          break;
        case "space":
          if (busy()) throw Error("An agent is working. Compact the database when it is done.");
          db.run("VACUUM");
          break;
        case "log":
          log.clear();
          break;
        case "secrets":
          await Promise.all((await savedSecrets()).map((path) => rm(path, { force: true })));
          break;
        case "temporary":
          for (const path of await leftovers()) await rm(path, { recursive: true, force: true });
          break;
        default:
          throw Error("This cannot be cleared.");
      }
      return read();
    },
  };
}
