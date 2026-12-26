import { realpath } from "node:fs/promises";
import type { CheckedOutPull } from "@w-code/pulls/model";
import { Effect } from "effect";
import { explain, removedSinceEffect } from "./branches";
import { gitMethod, mutate } from "./git";
import { attempt, io, refused } from "./effects";
import { Worktrees, same, type WorktreeOptions } from "./worktrees";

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

/** Downloads the commits, and says whether the branch is one of this repository or of a fork. */
const fetchHead = Effect.fn("Git.fetchHead")(function* (root: string, { number, head, sha }: PullHead) {
  const { git, remoteGit } = yield* Worktrees;
  const branch = "refs/heads/" + head;
  yield* git(root, "check-ref-format", branch).pipe(
    Effect.catch(() => refused("git.pull", "Git does not allow the name of this branch.")),
  );
  // GitHub and Forgejo have the first, GitLab the second, and the others neither.
  const refs = [`refs/pull/${number}/head`, `refs/merge-requests/${number}/head`];
  return yield* Effect.gen(function* () {
    const rows = yield* remoteGit(root, "ls-remote", "origin", branch, ...refs);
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
    yield* remoteGit(
      root,
      ...["fetch", "--quiet", "--no-tags", "--no-recurse-submodules", "--no-write-fetch-head"],
      ...["origin", fork ? ref! : `+${branch}:refs/remotes/origin/${head}`],
    );
    return { commit, fork, ref };
  }).pipe(
    Effect.catch(({ cause: error }) => {
      // Git can repeat the remote's address, which may hold a password.
      const reason = String((error as { stderr?: string }).stderr ?? "").replace(/\/\/[^/@\s]*@/g, "//");
      return refused(
        "git.pull",
        "Could not download the pull request. " + (reason.trim() || "Check your connection."),
      );
    }),
  );
});

/**
 * Checks out a pull request. A branch that is here already only moves forward, so commits and
 * changes of the user's own stay. `onHead` says whether all of the pull request is in it.
 */
export const checkoutPullEffect = Effect.fn("Git.checkoutPull")(function* (
  root: string,
  { pull, place, options, busy, created }: PullCheckout,
) {
  const { repository, git, checkouts, openBranch } = yield* Worktrees;
  const isAncestor = (root: string, commit: string, of: string) =>
    Effect.isSuccess(git(root, "merge-base", "--is-ancestor", commit, of));
  yield* repository(root);
  const fetched = yield* fetchHead(root, pull);
  if (!fetched)
    return yield* refused(
      "git.pull",
      "This pull request comes from a fork, and the service offers no copy of its branch here.",
    );
  // A turn can start during the download.
  if (place === "checkout" && (yield* attempt("git.busy", () => busy(root))))
    return yield* refused("git.pull", "An agent is working in this folder. Try again when it is done.");
  const { commit, fork, ref } = fetched;
  const branch = fork ? `pr-${pull.number}/${pull.head}` : pull.head;
  const local = "refs/heads/" + branch;
  const run = (folder: string, ...args: string[]) =>
    git(folder, ...args).pipe(
      Effect.catch(({ cause, message }) =>
        refused("git.pull", explain(((cause as { stderr?: string }).stderr || message).trim())),
      ),
    );

  const trees = yield* checkouts(root);
  // Git keeps a branch reserved for a worktree whose folder was deleted by hand.
  const gone = trees.find((tree) => tree.branch === branch && tree.status === "Missing");
  if (gone && !gone.locked) yield* run(root, "worktree", "remove", "--", gone.path);
  const open = trees.find((tree) => tree.branch === branch && !tree.unavailable);
  if (place === "worktree" && open && same(open.path, trees[0].path))
    return yield* refused(
      "git.pull",
      `${branch} is open in the project folder. Check it out in this repository, or switch that folder to another branch first.`,
    );
  if (place === "checkout" && open && !same(open.path, root))
    return yield* refused(
      "git.pull",
      `${branch} is open in a worktree. Check it out in a separate worktree to go there.`,
    );

  if (!(yield* Effect.isSuccess(git(root, "rev-parse", "--verify", "--quiet", local)))) {
    yield* run(root, "branch", "--no-track", "--", branch, commit);
    // `git pull` then follows the pull request. A plain `git push` to a fork is refused.
    yield* run(root, "config", `branch.${branch}.remote`, "origin");
    yield* run(root, "config", `branch.${branch}.merge`, fork ? ref! : local);
  } else if (!open && (yield* isAncestor(root, local, commit)))
    yield* run(root, "update-ref", local, commit);

  let removed: string[] = [];
  let folder = open?.path;
  if (place === "checkout") {
    const before = (yield* git(root, "rev-parse", "HEAD")).trim();
    if (!open) yield* run(root, "switch", "--quiet", "--no-guess", branch);
    else
      yield* run(root, "merge", "--quiet", "--ff-only", commit).pipe(
        Effect.catch((failure) =>
          /not possible to fast-forward|diverging/i.test(failure.message)
            ? Effect.void
            : Effect.fail(failure),
        ),
      );
    folder = root;
    removed = yield* removedSinceEffect(root, before);
  } else if (folder) {
    // Work in progress can keep it where it is. `onHead` then tells the user.
    const destination = folder;
    if (!(yield* attempt("git.busy", () => busy(destination)))) {
      const advance = git(destination, "merge", "--quiet", "--ff-only", commit);
      yield* Effect.ignore(same(destination, root) ? advance : mutate(destination, advance));
    }
  } else folder = yield* openBranch(root, branch, options, (path) => created?.(path, branch, commit));
  return {
    ...{ root: yield* io("git.realpath", () => realpath(folder!)), branch, fork, removed },
    created: place === "worktree" && !open,
    onHead: yield* isAncestor(root, commit, local),
  } satisfies Omit<CheckedOutPull, "link">;
});
export const checkoutPull = gitMethod((root: string, input: PullCheckout) =>
  mutate(root, checkoutPullEffect(root, input).pipe(Effect.provideService(Worktrees, Worktrees.live))),
);
