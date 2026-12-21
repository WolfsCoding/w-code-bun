import { lstatSync, mkdirSync, renameSync, rmdirSync, unlinkSync } from "node:fs";
import type { Entry, ExplorerEntry, ExplorerOperation } from "../protocol";
import { checkIgnoredPaths } from "./git";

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
export async function explorerEntries(root: string, entries: Entry[]): Promise<ExplorerEntry[]> {
  const ignored = await checkIgnoredPaths(
    root,
    entries.map((e) => e.path),
  ).catch(() => new Set<string>());
  return entries.map((e) =>
    ignored.has(e.path) || (e.directory && generated.has(e.name)) ? { ...e, ignored: true } : e,
  );
}

export async function findPaths(root: string, list: (path: string) => Promise<Entry[]>, query: string) {
  const needle = query.trim().toLowerCase().slice(0, 256);
  const entries: ExplorerEntry[] = [];
  if (!needle) return { entries, truncated: false };
  const queue = [""];
  // Bound directory fan-out and batch ignore checks across siblings.
  for (let index = 0; index < queue.length;) {
    const paths = queue.slice(index, index + 16);
    index += paths.length;
    const batches = await Promise.all(paths.map((p) => (p ? list(p).catch(() => []) : list(p))));
    for (const entry of await explorerEntries(root, batches.flat())) {
      if (entry.ignored) continue;
      if (entry.path.toLowerCase().includes(needle)) {
        if (entries.length === 200) return { entries, truncated: true };
        entries.push(entry);
      }
      if (entry.directory) queue.push(entry.path);
    }
  }
  return { entries, truncated: false };
}

export async function listFiles(root: string, list: (path: string) => Promise<Entry[]>, limit = 10_000) {
  const paths: string[] = [];
  const queue = [""];
  for (let index = 0; index < queue.length;) {
    const batch = queue.slice(index, index + 16);
    index += batch.length;
    const batches = await Promise.all(batch.map((p) => (p ? list(p).catch(() => []) : list(p))));
    for (const entry of await explorerEntries(root, batches.flat())) {
      if (entry.ignored) continue;
      if (entry.directory) queue.push(entry.path);
      else if (paths.length === limit) return { paths, truncated: true };
      else paths.push(entry.path);
    }
  }
  return { paths, truncated: false };
}

// All paths go through Workspace's component checks, even the destination of a move.
// No async gap between checking the source and mutating it within this host.
export function changeEntry(op: ExplorerOperation, target: (path: string) => string) {
  const source = target(op.path);
  if (op.kind === "mkdir") {
    mkdirSync(source);
    return true;
  }
  const stat = lstatSync(source);
  if (!(stat.isFile() || stat.isDirectory()) || stat.isDirectory() !== op.directory)
    throw Error("The entry changed on disk. Refresh and try again.");
  if (op.kind === "rename") {
    const destination = target(op.to);
    if (lstatSync(destination, { throwIfNoEntry: false })) throw Error("Destination already exists");
    renameSync(source, destination);
  } else if (op.kind === "delete") {
    // Never recursively delete an uninspected directory, including hidden metadata.
    if (op.directory) rmdirSync(source);
    else unlinkSync(source);
  } else throw Error("Unknown Explorer operation");
  return true;
}
