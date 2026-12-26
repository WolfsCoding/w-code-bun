import type { Database } from "bun:sqlite";
import { readdir, rm, stat } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import type { Storage, StoragePart } from "@w-code/contracts";

export const storageParts: readonly StoragePart[] = ["usage", "space", "log", "secrets", "temporary"];

const DAY = 24 * 60 * 60 * 1000;
/** Folders for a turn's images and for writing titles. The app deletes them unless it is ended first. */
const leftover = /^wcb-(images|text)-/;

class StorageError extends Schema.TaggedError<StorageError>()("StorageError", {
  operation: Schema.Literals(["database", "usage", "space", "log", "secrets", "temporary", "validate"]),
  cause: Schema.Defect(),
}) {
  override get message() {
    return `Storage operation failed (${this.operation}).`;
  }
}

const sync = <A>(operation: StorageError["operation"], run: () => A) =>
  Effect.try({ try: run, catch: (cause) => new StorageError({ operation, cause }) });

const remove = (part: "secrets" | "temporary", path: string) =>
  Effect.tryPromise({
    try: () => rm(path, { force: true, recursive: part === "temporary" }),
    catch: (cause) => new StorageError({ operation: part, cause }),
  }).pipe(Effect.uninterruptible);

// Files may disappear during a scan. Keep per-file stats within the scan's span.
const sizeOf = (path: string) =>
  Effect.tryPromise(() => stat(path)).pipe(
    Effect.match({ onSuccess: ({ size }) => size, onFailure: () => 0 }),
  );
const sum = (sizes: number[]) => sizes.reduce((total, size) => total + size, 0);

const folderSize = Effect.fn("Storage.folderSize")(function* (folder: string) {
  const entries = yield* Effect.tryPromise(() =>
    readdir(folder, { withFileTypes: true, recursive: true }),
  ).pipe(Effect.orElseSucceed(() => []));
  return sum(
    yield* Effect.forEach(
      entries.filter((entry) => entry.isFile()),
      (entry) => sizeOf(join(entry.parentPath, entry.name)),
      { concurrency: "unbounded" },
    ),
  );
});

const sizes = Effect.fn("Storage.sizes")(function* (paths: string[], size: typeof sizeOf) {
  const bytes = sum(yield* Effect.forEach(paths, size, { concurrency: "unbounded" }));
  return { bytes, count: paths.length };
});

type Options = {
  database: string;
  db: Database;
  logs?: { forget: () => void };
  log: { size: () => number; clear: () => void };
  /** Whether an agent is at work. */
  busy: () => boolean;
  temporary?: string;
};
export function makeStorage({ database, db, logs, log, busy, temporary = tmpdir() }: Options) {
  const folder = dirname(database);
  const secrets = join(folder, "secrets");
  const pages = (name: "page_count" | "freelist_count" | "page_size") =>
    (db.query(`PRAGMA ${name}`).get() as Record<string, number>)[name];
  const savedSecrets = Effect.fn("Storage.savedSecrets")(function* () {
    const names = yield* Effect.tryPromise(() => readdir(secrets)).pipe(Effect.orElseSucceed(() => []));
    return names.filter((name) => /^[0-9a-f]{32}$/.test(name)).map((name) => join(secrets, name));
  });
  /** A younger folder can belong to a turn that is running now, in this window or another. */
  const leftovers = Effect.fn("Storage.leftovers")(function* () {
    const entries = yield* Effect.tryPromise(() => readdir(temporary, { withFileTypes: true })).pipe(
      Effect.orElseSucceed(() => []),
    );
    const now = yield* Clock.currentTimeMillis;
    const old = yield* Effect.forEach(
      entries,
      (entry) => {
        if (!entry.isDirectory() || !leftover.test(entry.name)) return Effect.succeed([]);
        const path = join(temporary, entry.name);
        return Effect.tryPromise(() => stat(path)).pipe(
          Effect.match({
            onSuccess: (made) => (now - made.mtimeMs > DAY ? [path] : []),
            onFailure: () => [],
          }),
        );
      },
      { concurrency: "unbounded" },
    );
    return old.flat();
  });
  const read = Effect.fn("Storage.read")(function* (): Effect.fn.Return<Storage, StorageError> {
    const [files, folders] = yield* Effect.all([savedSecrets(), leftovers()], { concurrency: 2 });
    const [secrets, temporary, window, attachments] = yield* Effect.all(
      [
        sizes(files, sizeOf),
        sizes(folders, folderSize),
        folderSize(join(folder, "webview")),
        folderSize(join(folder, "attachments")),
      ],
      { concurrency: 4 },
    );
    const { kept, usage, space } = yield* sync("database", () => {
      const tableSize = db.query<{ bytes: number | null }, [string]>(
        `SELECT sum(pgsize) bytes FROM dbstat WHERE aggregate=TRUE AND name IN
        (SELECT name FROM sqlite_schema WHERE tbl_name=?)`,
      );
      const page = pages("page_size");
      const space = pages("freelist_count") * page;
      const count = logs
        ? db.query<{ n: number }, []>("SELECT count(*) n FROM logSessions").get()!.n
        : 0;
      // An empty table still has a page, which is nothing to clear.
      const tables = count ? ["logUsage", "logSessions", "logFiles"] : [];
      const usage = {
        bytes: tables.reduce((sum, table) => sum + (tableSize.get(table)?.bytes ?? 0), 0),
        count,
      };
      return { kept: pages("page_count") * page - space - usage.bytes + attachments, usage, space };
    });
    return {
      folder,
      kept,
      window,
      usage,
      space: { bytes: space, count: 0 },
      log: { bytes: yield* sync("log", () => log.size()), count: 0 },
      secrets,
      temporary,
    };
  });
  const clear = Effect.fn("Storage.clear")(function* (part: unknown) {
    switch (part) {
      case "usage":
        yield* sync(part, () => logs?.forget());
        break;
      case "space":
        yield* sync(part, () => {
          if (busy()) throw Error("An agent is working. Compact the database when it is done.");
          db.run("VACUUM");
          // The file gets smaller once the journal is written back to it.
          db.run("PRAGMA wal_checkpoint(TRUNCATE)");
        });
        break;
      case "log":
        yield* sync(part, () => log.clear());
        break;
      case "secrets":
        yield* Effect.forEach(yield* savedSecrets(), (path) => remove(part, path), {
          concurrency: "unbounded",
          discard: true,
        });
        break;
      case "temporary":
        for (const path of yield* leftovers()) yield* remove(part, path);
        break;
      default:
        return yield* new StorageError({
          operation: "validate",
          cause: Error("This cannot be cleared."),
        });
    }
    return yield* read();
  });
  return { read, clear };
}

export function storage(options: Options) {
  const store = makeStorage(options);
  const run = (effect: Effect.Effect<Storage, StorageError>) =>
    Effect.runPromise(Effect.mapError(effect, (failure) => failure.cause));
  return { read: () => run(store.read()), clear: (part: unknown) => run(store.clear(part)) };
}
