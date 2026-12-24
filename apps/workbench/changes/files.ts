import type { GitEntry, Repo } from "../../../packages/protocol";

/** One changed file. It has both entries when only a part of it goes into the next commit. */
export type ChangedFile = GitEntry & { staged?: GitEntry; unstaged?: GitEntry };
export type Included = boolean | "partly";

/** Splits the changes like WebStorm: files that HEAD has, and files that no commit has yet. */
export function changeGroups({ staged, unstaged }: NonNullable<Repo["checkout"]>) {
  const files = new Map<string, ChangedFile>();
  for (const entry of staged) files.set(entry.path, { ...entry, staged: entry });
  for (const entry of unstaged) {
    const index = files.get(entry.path)?.staged;
    files.set(entry.path, { ...entry, from: entry.from ?? index?.from, staged: index, unstaged: entry });
  }
  const groups = { tracked: [] as ChangedFile[], unversioned: [] as ChangedFile[] };
  for (const file of [...files.values()].sort((a, b) => a.path.localeCompare(b.path))) {
    // A new file stays where it is once it is checked, so its row does not jump.
    const { status } = file.staged ?? file;
    groups[status === "?" || status === "A" ? "unversioned" : "tracked"].push(file);
  }
  return groups;
}

export function included(file: ChangedFile): Included {
  return file.staged ? (file.unstaged ? "partly" : true) : false;
}

export function allIncluded(states: Included[]): Included {
  return states.every((state) => state === states[0]) ? (states[0] ?? false) : "partly";
}
