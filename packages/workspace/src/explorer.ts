import { existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Entry, ExplorerEntry, ExplorerOperation } from "@w-code/contracts";
import { checkIgnoredPaths, ignoreWalk, trackedPaths } from "./git";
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

/** On refresh, all expanded folders ask at once. Share the Git process for
 * listings that arrive together, without retaining results across refreshes. */
export function explorerReader(root: string) {
  let pending: Entry[][] = [];
  let checking: Promise<Set<string>> | undefined;
  const check = (entries: Entry[]) =>
    checkIgnoredPaths(
      root,
      entries.map((e) => e.path),
    );
  return async (entries: Entry[]): Promise<ExplorerEntry[]> => {
    if (!entries.length) return [];
    const batch = pending;
    batch.push(entries);
    checking ??= Bun.sleep(1).then(() => {
      pending = [];
      checking = undefined;
      return check(batch.flat());
    });
    const ignored = await checking.catch((error: Error) => {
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
/** What is in these folders, a few of them at a time. */
async function entriesIn(folders: string[], list: List) {
  const found: Entry[][] = [];
  for (let i = 0; i < folders.length; i += 16) {
    const batch = folders.slice(i, i + 16);
    found.push(...(await Promise.all(batch.map((p) => (p ? list(p).catch(() => []) : list(p))))));
  }
  return found.flat();
}

// File listings respect ignore rules even for tracked files. Explorer search includes
// tracked paths and is best effort when Git is unavailable.
async function* walk(root: string, list: List, search?: { showHidden: boolean; needle: string }) {
  const tracked = search && trackedPaths(root).catch(() => new Set<string>());
  let rules: ReturnType<typeof ignoreWalk> | undefined;
  try {
    rules = ignoreWalk(root);
  } catch (error) {
    if (!search) throw error;
  }
  try {
    for (let level = [""]; level.length;) {
      // Only directories can lead to more matches. Avoid asking Git about
      // thousands of files whose names already rule them out.
      const found = (await entriesIn(level, list)).filter(({ name, path, directory }) =>
        search
          ? (search.showHidden || !name.startsWith(".")) &&
            (directory ? !generated.has(name) : path.toLowerCase().includes(search.needle))
          : !searchExcluded.test(name),
      );
      const ignored = await rules?.check(found.map((e) => e.path)).catch(async (error) => {
        if (!search) throw error;
        await rules?.close();
        rules = undefined;
      });
      level = [];
      for (const entry of found) {
        if (ignored?.has(entry.path) && !(await tracked)?.has(entry.path)) continue;
        if (!search || !entry.directory || entry.path.toLowerCase().includes(search.needle)) yield entry;
        if (entry.directory) level.push(entry.path);
      }
    }
  } finally {
    // Windows holds a process's working directory open until it has exited.
    await Promise.all([rules?.close(), tracked]);
  }
}

export async function findPaths(root: string, list: List, query: string, showHidden: boolean) {
  const needle = query.trim().toLowerCase().slice(0, 256);
  const entries: ExplorerEntry[] = [];
  if (!needle) return { entries, truncated: false };
  for await (const entry of walk(root, list, { showHidden, needle })) {
    if (entries.length === 200) return { entries, truncated: true };
    entries.push(entry);
  }
  return { entries, truncated: false };
}

export async function listFiles(root: string, list: List, limit = 10_000) {
  const paths: string[] = [];
  for await (const entry of walk(root, list)) {
    if (entry.directory) continue;
    if (paths.length === limit) return { paths, truncated: true };
    paths.push(entry.path);
  }
  return { paths, truncated: false };
}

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
