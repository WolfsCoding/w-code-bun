import type { Branches, LocalBranch } from "@w-code/contracts";
import { pullReference } from "@w-code/pulls/model";
import { lower } from "../palette/match";

export type RefRow = Partial<LocalBranch> & {
  kind: "ref";
  id: string;
  depth: number;
  /** The full name, such as "refs/heads/feat/tags". */
  ref: string;
  name: string;
  /** The part of the name that its folders do not show. */
  label: string;
  current?: boolean;
  favorite?: boolean;
};
export type FoldRow = {
  kind: "fold";
  id: string;
  depth: number;
  label: string;
  folder: boolean;
  open: boolean;
};
/** What a project remembers about the menu. */
export type BranchView = { favorites: string[]; off: ("folders" | "recent" | "tags")[] };

/** Branch names hold no spaces, so what is typed gets dashes, like in WebStorm. */
export const newBranchName = (text: string) => text.trim().replace(/\s+/g, "-");

/** A pull request someone typed: #12, or its address. A bare number can be part of a branch name. */
export function typedPull(text: string) {
  const number = /^#([1-9]\d{0,9})$/.exec(text.trim())?.[1];
  return number ? Number(number) : pullReference(text);
}

export const canCreate = ({ local, remote }: Branches, name: string) =>
  !!name && !remote.includes(name) && !local.some((branch) => branch.name === name);

export function matcher(query: string) {
  const words = lower(query).split(/\s+/).filter(Boolean);
  return (name: string) => words.every((word) => lower(name).includes(word));
}

/** The visible rows of the tree. `toggled` holds the folds that are not in their first state. */
export function branchRows(
  { local, remote, tags, recent }: Branches,
  current: string,
  query: string,
  { favorites, off }: BranchView,
  toggled: ReadonlySet<string>,
) {
  const searching = !!query.trim();
  const matches = matcher(query);
  const rows: (RefRow | FoldRow)[] = [];
  const known = new Map(local.map((branch) => [branch.name, branch]));
  function fold(id: string, label: string, depth: number, folder: boolean, starts: boolean) {
    const open = searching || starts !== toggled.has(id);
    rows.push({ kind: "fold", id, label, depth, folder, open });
    return open;
  }
  function list(refs: RefRow[], depth: number, path: string) {
    const folders = new Map<string, RefRow[]>();
    const level: (RefRow | string)[] = [];
    for (const row of refs) {
      const slash = off.includes("folders") ? -1 : row.label.indexOf("/");
      if (slash < 0) {
        level.push({ ...row, depth });
        continue;
      }
      const name = row.label.slice(0, slash);
      if (!folders.has(name)) level.push(name);
      folders.set(name, [...(folders.get(name) ?? []), { ...row, label: row.label.slice(slash + 1) }]);
    }
    for (const item of level)
      if (typeof item !== "string") rows.push(item);
      else if (fold(path + item + "/", item, depth, true, true))
        list(folders.get(item)!, depth + 1, path + item + "/");
  }
  function section(id: string, label: string, prefix: string, names: string[], starts: boolean) {
    const refs = names.filter(matches).map((name): RefRow => {
      const ref = prefix + name;
      const own = prefix === "refs/heads/" ? known.get(name) : undefined;
      return {
        ...own,
        kind: "ref",
        id: id + ":" + ref,
        depth: 1,
        ref,
        name,
        label: name,
        current: !!own && name === current,
        favorite: favorites.includes(ref),
      };
    });
    const rank = (row: RefRow) => (row.current ? 0 : row.favorite ? 1 : 2);
    refs.sort((a, b) => rank(a) - rank(b));
    if (refs.length && fold(id, label, 0, false, starts)) list(refs, 1, id + ":");
  }
  const showRecent = !searching && !off.includes("recent");
  if (showRecent) {
    const names = [...new Set([current, ...recent])].filter((name) => known.has(name));
    section("recent", "Recent", "refs/heads/", names, true);
  }
  section("local", "Local", "refs/heads/", [...known.keys()], !showRecent);
  section("remote", "Remote", "refs/remotes/", remote, false);
  if (!off.includes("tags")) section("tags", "Tags", "refs/tags/", tags, false);
  return rows;
}
