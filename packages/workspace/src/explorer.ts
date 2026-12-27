import { existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Entry, ExplorerEntry, ExplorerOperation } from "@w-code/contracts";
import { Effect, Fiber } from "effect";
import { attempt, io, type WorkspaceError } from "./effects";
import { checkIgnoredPaths, ignoreWalk, trackedPathsEffect, gitMethod } from "./git";
import { deleteTree } from "./removeTree";

// Don't recurse into large generated directories, including in non-Git workspaces.
const generated = new Set([
  "node_modules",
  ".hutch",
  "build",
  "dist",
  "out",
  ".next",
  "coverage",
  "target",
]);
// W Code's default files.exclude and search.exclude. The .git folder is never listed.
const searchExcluded =
  /^(node_modules|bower_components|\.svn|\.hg|\.jj|\.DS_Store|Thumbs\.db|.*\.code-search)$/;

/** Batch reads started together, before disk I/O can spread them across ticks.
 * A single expansion can start its Git check as soon as the disk read finishes. */
export function explorerReader(root: string) {
  let pending: Promise<Entry[]>[] = [];
  let checking: Promise<Set<string>> | undefined;
  const check = (entries: Entry[]) =>
    checkIgnoredPaths(
      root,
      entries.map((e) => e.path),
    );
  return async (listing: Promise<Entry[]>): Promise<ExplorerEntry[]> => {
    const batch = pending;
    // The caller still gets its own listing error. Leave it out of the shared Git check.
    batch.push(listing.catch(() => []));
    checking ??= Promise.resolve().then(async () => {
      pending = [];
      checking = undefined;
      const entries = (await Promise.all(batch)).flat();
      return entries.length ? check(entries) : new Set<string>();
    });
    const shared = checking;
    const entries = await listing;
    if (!entries.length) return [];
    const ignored = await shared.catch((error: Error) => {
      // Git can reject the paths inside one submodule. Keep its failure local.
      if (batch.length > 1 && error.message.includes("submodule"))
        return check(entries).catch(() => new Set<string>());
      return new Set<string>();
    });
    return entries.map((e) =>
      ignored.has(e.path) || (e.directory && generated.has(e.name)) ? { ...e, ignored: true } : e,
    );
  };
}

type List = (path: string) => Promise<Entry[]>;
type ReadDirectory = (path: string) => Effect.Effect<Entry[], WorkspaceError>;

// A walk owns its Git subprocess. Closing stdin and waiting for exit releases the cwd on Windows.
const walk = Effect.fn("Explorer.walk")(function* (
  root: string,
  list: ReadDirectory,
  limit: number,
  search?: { showHidden: boolean; needle: string },
) {
  const tracked =
    search &&
    (yield* Effect.forkScoped(
      trackedPathsEffect(root).pipe(Effect.orElseSucceed(() => new Set<string>())),
      { startImmediately: true },
    ));
  const open = attempt("explorer.ignoreWalk", () => ignoreWalk(root));
  const entries: Entry[] = [];
  return yield* Effect.acquireUseRelease(
    search ? open.pipe(Effect.orElseSucceed(() => undefined)) : open,
    (rules) =>
      Effect.gen(function* () {
        let check = !!rules;
        for (let level = [""]; level.length;) {
          const batch = yield* Effect.forEach(
            level,
            (dir) => (dir ? list(dir).pipe(Effect.orElseSucceed(() => [])) : list(dir)),
            { concurrency: 16 },
          );
          const found = batch
            .flat()
            .filter(({ name, path, directory }) =>
              search
                ? (search.showHidden || !name.startsWith(".")) &&
                  (directory ? !generated.has(name) : path.toLowerCase().includes(search.needle))
                : !searchExcluded.test(name),
            );
          let ignored: Set<string> | undefined;
          if (rules && check) {
            const inspect = io("explorer.ignore", () => rules.check(found.map((entry) => entry.path)));
            ignored = yield* search ? inspect.pipe(Effect.orElseSucceed(() => undefined)) : inspect;
            check = ignored !== undefined;
          }
          level = [];
          for (const entry of found) {
            if (ignored?.has(entry.path) && (!tracked || !(yield* Fiber.join(tracked)).has(entry.path)))
              continue;
            if (entry.directory) level.push(entry.path);
            if (entry.directory && (!search || !entry.path.toLowerCase().includes(search.needle)))
              continue;
            if (entries.length === limit) return { entries, truncated: true };
            entries.push(entry);
          }
        }
        return { entries, truncated: false };
      }),
    (rules) => (rules ? io("explorer.close", () => rules.close()) : Effect.void),
  );
}, Effect.scoped);

export const findPathsEffect = Effect.fn("Explorer.findPaths")(function* (
  root: string,
  list: ReadDirectory,
  query: string,
  showHidden: boolean,
) {
  const needle = query.trim().toLowerCase().slice(0, 256);
  if (!needle) return { entries: [] as ExplorerEntry[], truncated: false };
  return yield* walk(root, list, 200, { showHidden, needle });
});

export const listFilesEffect = Effect.fn("Explorer.listFiles")(function* (
  root: string,
  list: ReadDirectory,
  limit = 10_000,
) {
  const { entries, truncated } = yield* walk(root, list, limit);
  return { paths: entries.map((entry) => entry.path), truncated };
});

const directoryReader = (list: List) => (path: string) => io("explorer.list", () => list(path));
export const findPaths = gitMethod((root: string, list: List, query: string, showHidden: boolean) =>
  findPathsEffect(root, directoryReader(list), query, showHidden),
);
export const listFiles = gitMethod((root: string, list: List, limit = 10_000) =>
  listFilesEffect(root, directoryReader(list), limit),
);

/** Says what failed and why, without the system's error code. */
function failureOf(
  op: ExplorerOperation,
  { code, message }: NodeJS.ErrnoException,
  target: (path: string) => string,
) {
  const verb = op.kind === "mkdir" ? "create" : op.kind;
  const partly = code && op.kind === "delete" && op.directory ? "completely " : "";
  const failed = `Could not ${partly}${verb} ${op.path}. `;
  if (!code) return failed + message.replace(/\.?$/, ".");
  if (code === "EEXIST") return failed + "It already exists.";
  if (code === "EBUSY")
    return failed + "It is in use by a terminal or another program. Close that and try again.";
  if (code === "EPERM" || code === "EACCES")
    return failed + "It may be in use, or you do not have permission.";
  if (op.kind === "delete") return failed + "Something else changed it at the same time. Try again.";
  if (code === "ENOENT" && !existsSync(dirname(target(op.kind === "rename" ? op.to : op.path))))
    return failed + "The folder to put it in does not exist.";
  if (code === "ENOENT" || code === "EINVAL" || code === "ENAMETOOLONG")
    return failed + "The name is too long or has characters that are not allowed.";
  return failed + "The system did not allow it.";
}

// All paths go through Workspace's component checks, even the destination of a move.
export async function changeEntry(op: ExplorerOperation, target: (path: string) => string) {
  try {
    await change(op, target);
    return true;
  } catch (error) {
    throw Error(failureOf(op, error as NodeJS.ErrnoException, target));
  }
}

// No async gap between checking the source and mutating it within this host.
async function change(op: ExplorerOperation, target: (path: string) => string) {
  const source = target(op.path);
  if (op.kind === "create") {
    mkdirSync(dirname(source), { recursive: true });
    return writeFileSync(source, "", { flag: "wx" });
  }
  if (op.kind === "mkdir") return mkdirSync(source);
  const stat = lstatSync(source, { throwIfNoEntry: false });
  if (!stat || !(stat.isFile() || stat.isDirectory()) || stat.isDirectory() !== op.directory)
    throw Error("It changed on disk. Refresh and try again.");
  if (op.kind === "rename") {
    const destination = target(op.to);
    if (lstatSync(destination, { throwIfNoEntry: false })) throw Error(op.to + " already exists.");
    renameSync(source, destination);
  } else if (op.kind === "delete") {
    if (op.directory) await deleteTree(source);
    else unlinkSync(source);
  } else throw Error("Unknown Explorer operation");
}
