import { compareFileTreeEntries, type FileTreeSortEntry } from "@pierre/trees";
import type { ExplorerEntry } from "../../../packages/protocol";
import type { FileGroups } from "../../../packages/preferences/fileGroups";
import { nest, type nestingRules } from "../../../packages/preferences/nesting";
import { bare, treePath } from "./paths";

export type Arrange = { rules: ReturnType<typeof nestingRules>; groups: FileGroups };
/** A row whose path in the tree is not the path of a file or folder on disk. */
export type PlacedRow =
  | { kind: "group"; name: string; folder: string }
  /** `parent` has other files nested under it, so the tree knows it as a folder. */
  | { kind: "file"; path: string; parent: boolean };
type Placed = ReadonlyMap<string, PlacedRow>;

/** An invisible character keeps a group apart from a file or folder of the same name. */
const mark = "\u2060";
export const groupPath = (dir: string, name: string) => dir + name + mark + "/";

/** The file name that gives a row its icon, for a row the tree would show as a folder. */
export function iconName(row?: PlacedRow) {
  if (row?.kind === "group") return /\.[^\s.]+$/.test(row.name) ? row.name : undefined;
  return row?.parent ? row.path.slice(row.path.lastIndexOf("/") + 1) : undefined;
}

/** Folders, then files and groups by name. */
export const compareRows = (placed: Placed) => (a: FileTreeSortEntry, b: FileTreeSortEntry) => {
  const rank = ({ path, isDirectory }: FileTreeSortEntry) => (isDirectory && !placed.has(path) ? 0 : 1);
  const file = (entry: FileTreeSortEntry) => ({
    ...entry,
    segments: entry.segments.map((name) => name.replace(mark, "")),
    isDirectory: false,
  });
  return rank(a) - rank(b) || compareFileTreeEntries(file(a), file(b)) || compareFileTreeEntries(a, b);
};

/**
 * Places the entries of one folder. `children` lists the rows of `dir` first, then those of each
 * group and nesting file in it. `placed` holds the rows that moved, by their path in the tree.
 */
export function arrange(dir: string, entries: ExplorerEntry[], { rules, groups }: Arrange) {
  const placed = new Map<string, PlacedRow>();
  const children = new Map<string, string[]>([[dir, []]]);
  const add = (at: string, path: string) => children.get(at)!.push(path);
  const files = entries.filter((e) => !e.directory);
  const groupOf = new Map(
    Object.entries(groups).flatMap(([name, paths]) => paths.map((path) => [path, name] as const)),
  );
  const nested = nest(
    files.map((e) => e.name),
    rules,
  );
  const under = new Map<string, string[]>();
  for (const [name, root] of nested) {
    // A file someone put in a group stays there, wherever its parent is.
    const own = groupOf.get(dir + name);
    if (own !== undefined && own !== groupOf.get(dir + root)) nested.delete(name);
    else under.set(root, [...(under.get(root) ?? []), name]);
  }
  for (const { path } of files) {
    const name = groupOf.get(path);
    const at = name !== undefined && groupPath(dir, name);
    if (!at || children.has(at)) continue;
    placed.set(at, { kind: "group", name, folder: dir });
    children.set(at, []);
    add(dir, at);
  }
  const roots = files
    .filter((e) => !nested.has(e.name))
    .map((e) => {
      const name = groupOf.get(e.path);
      return { ...e, at: name === undefined ? dir : groupPath(dir, name) };
    });
  for (const e of entries) if (e.directory) add(dir, treePath(e));
  const rows = new Map(Array.from(children, ([at, paths]) => [at, paths.length]));
  for (const { at } of roots) rows.set(at, rows.get(at)! + 1);
  for (const { name, path, at } of roots) {
    const names = under.get(name) ?? [];
    // The tree shows a folder and the only folder in it as one row. A file must not end up there.
    const parent = names.length > 0 && (at === "" || rows.get(at)! > 1);
    const row = at + name + (parent ? "/" : "");
    const home = parent ? row : at;
    add(at, row);
    if (parent) children.set(row, []);
    if (row !== path) placed.set(row, { kind: "file", path, parent });
    for (const child of names) {
      add(home, home + child);
      if (home !== dir) placed.set(home + child, { kind: "file", path: dir + child, parent: false });
    }
  }
  const compare = compareRows(placed);
  for (const [at, paths] of children) {
    const sortable = paths.map((path) => {
      const basename = bare(path).slice(at.length);
      return { path, basename, segments: [basename], depth: 1, isDirectory: path.endsWith("/") };
    });
    // The tree adds rows that arrive in order much faster.
    children.set(
      at,
      sortable.sort(compare).map(({ path }) => path),
    );
  }
  return { children, placed };
}
