import type { Preferences } from "@w-code/preferences";
import type { Repo, Thread } from "@w-code/contracts";
import type { WorktreeStart } from "@w-code/contracts/worktree";

/** A thread that nothing was sent from, so it can still work anywhere. */
export const canMove = (thread: Thread) =>
  !thread.messages.length && !thread.queue?.length && !thread.side && !thread.settled;

/** Whether sending the first message of `thread` makes a worktree for it. */
export const startsInWorktree = (thread: Thread, { threadStart }: Pick<Preferences, "threadStart">) =>
  canMove(thread) && !thread.worktree && (thread.start?.kind ?? threadStart) === "worktree";

/** What a folder has checked out. Undefined where Git cannot add a worktree. */
export const startingBranch = ({ branch, checkout }: Repo) =>
  checkout?.head && !checkout.readOnly ? branch : undefined;

export const pickedBase = ({ start }: Thread) => (start?.kind === "worktree" ? start.base : undefined);

export const startsFromRemote = (
  { start }: Thread,
  { worktreeFromRemote }: Pick<Preferences, "worktreeFromRemote">,
) => (start?.kind === "worktree" ? start.fromRemote : undefined) ?? worktreeFromRemote;

/** Whether a base is a branch of a remote that no local one hides. */
export const isRemoteBase = ({ bases, remotes = [] }: WorktreeStart, base: string) =>
  !bases.some(({ ref }) => ref === base) && remotes.some(({ ref }) => ref === base);

export function baseOf({ bases, remotes = [], base }: WorktreeStart, picked = base) {
  const found = [...bases, ...remotes].find(({ ref }) => ref === picked);
  if (!found) throw Error(`There is no branch ${picked} anymore. Choose another one to start from.`);
  return found;
}

/** The other repositories a new thread takes along. A long list is left for the user to pick from. */
export function pickedRepositories({ start }: Thread, { repositories = [] }: WorktreeStart) {
  const picked = start?.kind === "worktree" ? start.repositories : undefined;
  const paths = repositories.map(({ path }) => path);
  return picked ? paths.filter((path) => picked.includes(path)) : paths.length > 8 ? [] : paths;
}
/** Branch names that are in use in the project or in a repository that can come along. */
export const takenBranches = ({ bases, repositories = [] }: WorktreeStart) => [
  ...bases.map(({ ref }) => ref),
  ...repositories.flatMap(({ branches }) => branches),
];

/** `name`, or the first numbered one that Git can add. A branch cannot be a folder of another one. */
export function freeBranch(name: string, taken: string[]) {
  const used = taken.map((branch) => branch.toLowerCase());
  if (used.some((other) => name.toLowerCase().startsWith(other + "/"))) name = name.replaceAll("/", "-");
  for (let n = 1; ; n++) {
    const branch = n === 1 ? name : name + "-" + n;
    const wanted = branch.toLowerCase();
    if (!used.some((other) => other === wanted || other.startsWith(wanted + "/"))) return branch;
  }
}

/** The worktree another thread of this project worked in last. */
export function previousWorktree(thread: Thread, threads: Thread[], { trees }: WorktreeStart) {
  const paths = new Map(trees.map((tree) => [tree.path, tree]));
  const latest = threads
    .filter(
      (other) =>
        other.project === thread.project &&
        !other.archivedAt &&
        !!other.worktree &&
        other.worktree !== thread.worktree &&
        paths.has(other.worktree),
    )
    .sort((a, b) => b.updated - a.updated)[0];
  return latest && paths.get(latest.worktree!);
}

/** Moves an unsent thread. The files that are open in it belong to the folder it leaves. */
export const moveTo = (thread: Thread, worktree?: string): Partial<Thread> =>
  thread.worktree === worktree
    ? {}
    : { worktree, tabs: [], active: "", editorGroups: undefined, activeGroup: undefined };
