import type { ExplorerEntry } from "@w-code/contracts";

export const treePath = (e: ExplorerEntry) => e.path + (e.directory ? "/" : "");
export const bare = (path: string) => path.replace(/\/$/, "");
export const parent = (path: string) => path.slice(0, path.lastIndexOf("/") + 1);
export type PathMatches = { needle: string; entries: ExplorerEntry[] };

/** A refresh can reuse the existing rows only if order, type and Git visibility all agree. */
export function sameListing(previous: ExplorerEntry[] | undefined, entries: ExplorerEntry[]) {
  return (
    previous?.length === entries.length &&
    previous.every((entry, i) => {
      const next = entries[i];
      return (
        entry.path === next.path && entry.directory === next.directory && entry.ignored === next.ignored
      );
    })
  );
}

/** Include loaded paths (even ignored files) that the workspace search may have skipped. */
export function searchPaths(
  value: string,
  entries: ExplorerEntry[],
  listings: Iterable<ExplorerEntry[]>,
  shown: (entry: ExplorerEntry) => boolean,
) {
  const paths = new Set(entries.filter(shown).map(treePath));
  const needle = value.replaceAll("\\", "/").toLowerCase();
  for (const listing of listings) {
    for (const entry of listing) {
      const path = treePath(entry);
      if (path.toLowerCase().includes(needle) && shown(entry)) paths.add(path);
    }
  }
  return [...paths];
}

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
