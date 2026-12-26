/** Where a new thread is to work. A worktree is made when its first message is sent. */
export type ThreadStart =
  | { kind: "checkout" }
  | {
      kind: "worktree";
      /** A local branch, or a remote one such as "origin/main". */
      base?: string;
      /** Whether to fetch the base first. A setting decides without it. */
      fromRemote?: boolean;
      /** The other repositories of the project that come along, by path. */
      repositories?: string[];
    };
/** What a new worktree can start from. */
export type WorktreeStart = {
  bases: { ref: string; commit: string }[];
  /** With the remote's name, such as "origin/main". */
  remotes?: { ref: string; commit: string }[];
  /** The branch it starts from unless another one is picked. */
  base: string;
  /** The checkouts there are already. */
  trees: { path: string; branch: string }[];
  /** The repositories inside the project that can come along, with the names of their branches. */
  repositories?: { path: string; branches: string[] }[];
};

/** What removing a worktree deletes for good, and what keeps it from being removed. */
export type WorktreeLoss = {
  path: string;
  /** Empty for a detached HEAD. */
  branch: string;
  head: string;
  /** Why it cannot be removed at all. */
  blocked?: string;
  /** Edits to files Git tracks, staged or not. */
  changes: { path: string; status: string }[];
  /** New files that no commit has. */
  untracked: string[];
  /** Files and folders Git ignores. `files` counts what an ignored folder holds. */
  ignored: { path: string; files: number; bytes: number }[];
  /** Git repositories inside the worktree with work of their own. */
  repositories: { path: string; note: string }[];
  /** Files with unsaved editor text. */
  unsaved: string[];
  /**
   * Commits that no other branch, tag or remote has, the newest first. They are lost when HEAD
   * is detached or the branch is deleted too. `commitCount` counts the ones past the list's end.
   */
  commits: { hash: string; subject: string }[];
  commitCount: number;
  /** When a file or a thread in it last changed. */
  activity: number;
  /** Names exactly this state. Removing is refused once anything in it has changed. */
  fingerprint: string;
};
export type WorktreeRemoval = {
  /** Of the loss the user reviewed. */
  fingerprint: string;
  /** Deletes the branch, with the commits only it has. */
  deleteBranch?: boolean;
};
/** A removed worktree that a thread may still name. It can be made again from its branch. */
export type RemovedWorktree = { root: string; project: string; branch: string };
export type CleanupReport = {
  time: number;
  removed: RemovedWorktree[];
  kept: { root: string; branch: string; reason: string }[];
};

const count = (n: number, one: string, many = one + "s") => `${n} ${n === 1 ? one : many}`;

/** What would be deleted for good, in a few words each. Empty when nothing is lost. */
export function lossSummary(loss: WorktreeLoss, deleteBranch = false) {
  const { changes, untracked, ignored, repositories, unsaved, commitCount, branch } = loss;
  return [
    changes.length && count(changes.length, "uncommitted change"),
    untracked.length && count(untracked.length, "untracked file"),
    ignored.length && count(ignored.length, "ignored file or folder", "ignored files or folders"),
    repositories.length && count(repositories.length, "repository inside", "repositories inside"),
    unsaved.length && count(unsaved.length, "unsaved file"),
    (deleteBranch || !branch) &&
      commitCount &&
      count(commitCount, "commit only here", "commits only here"),
  ].filter((part) => typeof part === "string");
}
