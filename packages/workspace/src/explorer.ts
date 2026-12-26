import { existsSync, lstatSync, mkdirSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";
import type { Entry, ExplorerEntry, ExplorerOperation } from "@w-code/contracts";
import { checkIgnoredPaths, trackedIgnored } from "./git";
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

export async function explorerEntries(root: string, entries: Entry[]): Promise<ExplorerEntry[]> {
  const ignored = await checkIgnoredPaths(
    root,
    entries.map((e) => e.path),
  ).catch(() => new Set<string>());
  return entries.map((e) =>
    ignored.has(e.path) || (e.directory && generated.has(e.name)) ? { ...e, ignored: true } : e,
  );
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

/** Searches level by level, since a Git process for every few folders takes seconds. */
export async function findPaths(root: string, list: List, query: string, showHidden: boolean) {
  const needle = query.trim().toLowerCase().slice(0, 256);
  const entries: ExplorerEntry[] = [];
  if (!needle) return { entries, truncated: false };
  const tracked = trackedIgnored(root).catch(() => new Set<string>());
  for (let level = [""]; level.length;) {
    const found = await entriesIn(level, list);
    const paths = found.map((e) => e.path);
    const ignored = await checkIgnoredPaths(root, paths, "--no-index").catch(() => new Set<string>());
    level = [];
    for (const entry of found) {
      if (ignored.has(entry.path) && !(await tracked).has(entry.path)) continue;
      if (entry.directory && generated.has(entry.name)) continue;
      if (!showHidden && entry.name.startsWith(".")) continue;
      if (entry.path.toLowerCase().includes(needle)) {
        if (entries.length === 200) return { entries, truncated: true };
        entries.push(entry);
      }
      if (entry.directory) level.push(entry.path);
    }
  }
  return { entries, truncated: false };
}

// Like W Code's file search, ignore rules win over the index. That also keeps Git from
// rejecting a whole batch for one path inside a submodule. Without a repository there
// are no rules; any other failure must not pass ignored files off as found.
async function searchIgnored(root: string, paths: string[]) {
  return checkIgnoredPaths(root, paths, "--no-index").catch((error: Error) => {
    if (error.message.includes("not a git repository")) return new Set<string>();
    throw error;
  });
}

export async function listFiles(root: string, list: List, limit = 10_000) {
  const paths: string[] = [];
  for (let level = [""]; level.length;) {
    const entries = await entriesIn(level, list);
    const ignored = await searchIgnored(
      root,
      entries.map((e) => e.path),
    );
    level = [];
    for (const entry of entries) {
      if (ignored.has(entry.path) || searchExcluded.test(entry.name)) continue;
      if (entry.directory) level.push(entry.path);
      else if (paths.length === limit) return { paths, truncated: true };
      else paths.push(entry.path);
    }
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
