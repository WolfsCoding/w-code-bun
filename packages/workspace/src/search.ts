import ignore from "ignore";
import type { Workspace } from ".";
import type { SearchOptions, SearchResults } from "@w-code/contracts/search";
import { createTextSearch } from "./searchText";
import { ignoredPaths } from "./git";

const excludedFolders = new Set([
  "node_modules",
  ".hutch",
  "build",
  "dist",
  "out",
  ".next",
  "coverage",
  "target",
]);
/** How many files are read at once. One after another takes minutes in a large repository. */
const READ_AHEAD = 32;
// A bare glob applies at any depth. "./" anchors to this checkout. Keep brace lists intact.
function patterns(input = "") {
  const globs = input
    .split(/,(?![^{}]*\})/)
    .map((s) => s.trim().replaceAll("\\", "/").replace(/\/$/, ""))
    .filter(Boolean)
    .map((s) => {
      const pattern = s.startsWith("./") ? s.slice(2) : "**/" + s;
      return new Bun.Glob(process.platform === "win32" ? pattern.toLowerCase() : pattern);
    });
  return (path: string) =>
    globs.some((glob) => glob.match(process.platform === "win32" ? path.toLowerCase() : path));
}

type Rules = { offset: number; matcher: ignore.Ignore }[];
function decision(rules: Rules, path: string) {
  for (const { offset, matcher } of rules) {
    const result = matcher.test(path.slice(offset));
    if (result.ignored || result.unignored) return result.ignored;
  }
}

export async function searchContents(
  ws: Workspace,
  root: string,
  options: SearchOptions,
  signal?: AbortSignal,
  legacy = false,
) {
  const results: SearchResults = { groups: [], truncated: false };
  if (!options.query.trim()) return results;
  const { scan } = createTextSearch(options, results, legacy);
  const bufferPaths = new Set(options.bufferPaths);
  const include = patterns(options.include);
  const exclude = patterns(options.exclude);
  const scope = options.paths && new Set(options.paths);
  function parents(paths?: Set<string>) {
    const folders = new Set<string>();
    for (const path of paths ?? []) {
      for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1))
        folders.add(path.slice(0, i));
    }
    return folders;
  }
  const folders = parents(scope);
  const bufferFolders = parents(bufferPaths);
  let diskFull = false;
  const useIgnore = options.useIgnore !== false;
  signal?.throwIfAborted();
  const ignored = useIgnore
    ? await ignoredPaths(root).catch(() => new Set<string>())
    : new Set<string>();
  const reading: { path: string; file: Promise<{ text: string; version: string } | null> }[] = [];
  /** Scans the file that has waited longest. True when there is nothing left to look for. */
  async function scanNext() {
    const { path, file } = reading.shift()!;
    const read = await file;
    signal?.throwIfAborted();
    if (!read) return false;
    if (bufferPaths.delete(path)) {
      (results.bufferPaths ??= []).push(path);
      return diskFull && !bufferPaths.size;
    }
    if (diskFull || !scan(path, read.text, read.version)) return false;
    diskFull = results.truncated = true;
    return !bufferPaths.size;
  }
  async function visit(dir: string, git: Rules, local: Rules, included: boolean): Promise<boolean> {
    signal?.throwIfAborted();
    const entries = await ws.list(dir);
    if (useIgnore) {
      for (const entry of entries) {
        if (entry.name !== ".gitignore" && entry.name !== ".ignore") continue;
        const file = await ws.read(entry.path).catch(() => null);
        if (!file) continue;
        const rule = {
          offset: dir ? dir.length + 1 : 0,
          matcher: ignore({ ignorecase: process.platform === "win32" }).add(file.text),
        };
        if (entry.name === ".ignore") local = [rule, ...local];
        else git = [rule, ...git];
      }
    }
    for (const { path, name, directory } of entries) {
      signal?.throwIfAborted();
      if (scope && !(directory ? folders : scope).has(path)) continue;
      // Reaching the disk cap must not hide an open file later in the tree.
      if (diskFull && !(directory ? bufferFolders : bufferPaths).has(path)) continue;
      if (exclude(path)) continue;
      const inScope = included || include(path);
      if (!directory && !inScope) continue;
      const key = directory ? path + "/" : path;
      if (
        useIgnore &&
        (decision(local, key) ??
          decision(git, key) ??
          (ignored.has(key) || (directory && excludedFolders.has(name))))
      )
        continue;
      if (directory) {
        if (
          await visit(path, git, local, inScope).catch((error) => {
            if (signal?.aborted || (error.code !== "EACCES" && error.code !== "ENOENT")) throw error;
            return false;
          })
        )
          return true;
        continue;
      }
      reading.push({ path, file: ws.read(path).catch(() => null) });
      if (reading.length === READ_AHEAD && (await scanNext())) return true;
    }
    return false;
  }
  let done = await visit("", [], [], !options.include?.trim());
  while (!done && reading.length) done = await scanNext();
  if (done) results.truncated = true;
  return results;
}
