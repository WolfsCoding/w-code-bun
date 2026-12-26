import { realpath } from "node:fs/promises";
import type { CheckedOutPull } from "@w-code/pulls/model";
import { explain, removedSince } from "./branches";
import {
  checkouts,
  git,
  openBranch,
  remoteGit,
  repository,
  same,
  type WorktreeOptions,
} from "./worktrees";

export type PullHead = {
  number: number;
  /** The name of its branch, in the repository it comes from. */
  head: string;
  sha: string;
};
export type PullCheckout = {
  pull: PullHead;
  /** `worktree` gives it a folder of its own. `checkout` switches the branch of this folder. */
  place: "worktree" | "checkout";
  options?: WorktreeOptions;
  /** Whether an agent works in a folder. Nothing changes in it then. */
  busy: (root: string) => boolean;
  /** Told about a new worktree as soon as it exists. */
  created?: (root: string, branch: string, commit: string) => void;
};

const succeeds = (work: Promise<unknown>) =>
  work.then(
    () => true,
    () => false,
  );
const isAncestor = (root: string, commit: string, of: string) =>
  succeeds(git(root, "merge-base", "--is-ancestor", commit, of));

/** Downloads the commits, and says whether the branch is one of this repository or of a fork. */
async function fetchHead(root: string, { number, head, sha }: PullHead) {
  const branch = "refs/heads/" + head;
  await git(root, "check-ref-format", branch).catch(() => {
    throw Error("Git does not allow the name of this branch.");
  });
  // GitHub and Forgejo have the first, GitLab the second, and the others neither.
  const refs = [`refs/pull/${number}/head`, `refs/merge-requests/${number}/head`];
  try {
    const rows = await remoteGit(root, "ls-remote", "origin", branch, ...refs);
    const found = new Map(
      rows
        .split(/\r?\n/)
        .filter(Boolean)
        .map((row) => {
          const [commit, ref] = row.split("\t");
          return [ref, commit];
        }),
    );
    const ref = refs.find((ref) => found.has(ref));
    const own = found.get(branch);
    const commit = ref ? found.get(ref)! : own?.startsWith(sha) ? own : undefined;
    if (!commit) return;
    // A fork can have a branch of the same name as one here. Only the commit tells them apart.
    const fork = own !== commit;
    await remoteGit(
      root,
      ...["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head"],
      ...["origin", fork ? ref! : `+${branch}:refs/remotes/origin/${head}`],
    );
    return { commit, fork, ref };
  } catch (error) {
    // Git can repeat the remote's address, which may hold a password.
    const reason = String((error as { stderr?: string }).stderr ?? "").replace(/\/\/[^/@\s]*@/g, "//");
    throw Error("Could not download the pull request. " + (reason.trim() || "Check your connection."));
  }
}

/**
 * Checks out a pull request. A branch that is here already only moves forward, so commits and
 * changes of the user's own stay. `onHead` says whether all of the pull request is in it.
 */
export async function checkoutPull(
  root: string,
  { pull, place, options, busy, created }: PullCheckout,
): Promise<Omit<CheckedOutPull, "link">> {
  await repository(root);
  const fetched = await fetchHead(root, pull);
  if (!fetched)
    throw Error(
      "This pull request comes from a fork, and the service offers no copy of its branch here.",
    );
  // A turn can start during the download.
  if (place === "checkout" && busy(root))
    throw Error("An agent is working in this folder. Try again when it is done.");
  const { commit, fork, ref } = fetched;
  const branch = fork ? `pr-${pull.number}/${pull.head}` : pull.head;
  const local = "refs/heads/" + branch;
  const run = (folder: string, ...args: string[]) =>
    git(folder, ...args).catch((error: { stderr?: string; message: string }) => {
      throw Error(explain((error.stderr || error.message).trim()));
    });

  const trees = await checkouts(root);
  // Git keeps a branch reserved for a worktree whose folder was deleted by hand.
  const gone = trees.find((tree) => tree.branch === branch && tree.status === "Missing");
  if (gone && !gone.locked) await run(root, "worktree", "remove", "--", gone.path);
  const open = trees.find((tree) => tree.branch === branch && !tree.unavailable);
  if (place === "worktree" && open && same(open.path, trees[0].path))
    throw Error(
      `${branch} is open in the project folder. Check it out in this repository, or switch that folder to another branch first.`,
    );
  if (place === "checkout" && open && !same(open.path, root))
    throw Error(`${branch} is open in a worktree. Check it out in a separate worktree to go there.`);

  if (!(await succeeds(git(root, "rev-parse", "--verify", "--quiet", local)))) {
    await run(root, "branch", "--no-track", "--", branch, commit);
    // `git pull` then follows the pull request. A plain `git push` to a fork is refused.
    await run(root, "config", `branch.${branch}.remote`, "origin");
    await run(root, "config", `branch.${branch}.merge`, fork ? ref! : local);
  } else if (!open && (await isAncestor(root, local, commit)))
    await run(root, "update-ref", local, commit);

  let removed: string[] = [];
  let folder = open?.path;
  if (place === "checkout") {
    const before = (await git(root, "rev-parse", "HEAD")).trim();
    if (!open) await run(root, "switch", "--quiet", "--no-guess", branch);
    else await run(root, "merge", "--quiet", "--ff-only", commit).catch(keepDiverged);
    folder = root;
    removed = await removedSince(root, before);
  } else if (folder) {
    // Work in progress can keep it where it is. `onHead` then tells the user.
    if (!busy(folder)) await succeeds(git(folder, "merge", "--quiet", "--ff-only", commit));
  } else folder = await openBranch(root, branch, options, (path) => created?.(path, branch, commit));
  return {
    ...{ root: await realpath(folder), branch, fork, removed },
    created: place === "worktree" && !open,
    onHead: await isAncestor(root, commit, local),
  };
}
function keepDiverged(error: Error) {
  if (!/not possible to fast-forward|diverging/i.test(error.message)) throw error;
}
