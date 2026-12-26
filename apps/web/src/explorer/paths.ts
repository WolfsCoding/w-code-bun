import type { ExplorerEntry } from "@w-code/contracts";

export const treePath = (e: ExplorerEntry) => e.path + (e.directory ? "/" : "");
export const bare = (path: string) => path.replace(/\/$/, "");
export const parent = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export type PathMatches = { needle: string; entries: ExplorerEntry[] };

/** When the new query contains the last complete query, every possible hit is local. */
export function refinePaths(previous: PathMatches | undefined, value: string) {
  const needle = value.trim().toLowerCase().slice(0, 256);
  if (!previous || !needle.includes(previous.needle)) return;
  return previous.entries.filter((entry) => entry.path.toLowerCase().includes(needle));
}
export const absolute = (root: string, path: string) =>
  root.replace(/[\\/]$/, "") + (root.includes("\\") ? "\\" + path.replaceAll("/", "\\") : "/" + path);

/** Whether `path` or a folder around it is one of `paths`, which have no slash at the end. */
export function within(paths: ReadonlySet<string>, path: string) {
  for (let end = path.indexOf("/"); end >= 0; end = path.indexOf("/", end + 1))
    if (paths.has(path.slice(0, end))) return true;
  return paths.has(path);
}
