import type { GitEntry } from "@w-code/contracts";
import type { PublishState } from "@w-code/contracts/publish";
import { Effect } from "effect";
import { command, describeEntriesEffect, gitMethod, mutate, patchArgs } from "./git";
import { refused } from "./effects";

const remoteHead = "refs/remotes/origin/";

/** The checked out branch, or "" on a detached HEAD. */
const currentBranch = Effect.fn("Git.currentBranch")(function* (root: string) {
  return (yield* command(root, ["branch", "--show-current"]).pipe(
    Effect.orElseSucceed(() => ""),
  )).trim();
});

/** The branches last fetched from origin. */
export const remoteBranchesEffect = Effect.fn("Git.remoteBranches")(function* (root: string) {
  const refs = yield* command(root, ["for-each-ref", "--format=%(refname)", remoteHead]);
  return refs
    .split(/\r?\n/)
    .filter((ref) => ref && ref !== remoteHead + "HEAD")
    .map((ref) => ref.slice(remoteHead.length));
});
export const remoteBranches = gitMethod(remoteBranchesEffect);

/** The default branch of origin, as last fetched. */
const defaultBase = Effect.fn("Git.defaultBase")(function* (root: string) {
  const remote = yield* command(root, ["symbolic-ref", "--quiet", remoteHead + "HEAD"]).pipe(
    Effect.orElseSucceed(() => ""),
  );
  for (const ref of [remote.trim(), remoteHead + "main", remoteHead + "master"]) {
    const commit = ref + "^{commit}";
    const found =
      ref &&
      (yield* command(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", commit]).pipe(
        Effect.orElseSucceed(() => ""),
      ));
    if (found) return ref;
  }
});

/** What decides where the commits of the checked out branch can go. Asks no other computer. */
export const publishStateEffect = Effect.fn("Git.publishState")(function* (root: string) {
  const [remotes, base] = yield* Effect.all([command(root, ["remote"]), defaultBase(root)], {
    concurrency: 2,
  });
  const origin = remotes.split(/\r?\n/).includes("origin");
  if (!origin || !base?.startsWith(remoteHead)) return { origin, beyond: 0 };
  const count = yield* command(root, ["rev-list", "--count", base + "..HEAD", "--"]).pipe(
    Effect.orElseSucceed(() => "0"),
  );
  return { origin, main: base.slice(remoteHead.length), beyond: Number(count) } satisfies Omit<
    PublishState,
    "pulls"
  >;
});
export const publishState = gitMethod(publishStateEffect);

/** What the checkout adds to a branch of origin. The oldest commit comes first. */
export const comparisonEffect = Effect.fn("Git.comparison")(function* (root: string, base: string) {
  if (!(yield* remoteBranchesEffect(root)).includes(base))
    return yield* refused("git.publish", "Choose a branch of origin as the base.");
  const [branch, head, log, stat] = yield* Effect.all(
    [
      currentBranch(root),
      command(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
      command(root, [
        "log",
        "-z",
        "-n",
        "100",
        "--reverse",
        "--no-merges",
        "--no-show-signature",
        "--encoding=UTF-8",
        "--format=%s%n%b",
        remoteHead + base + "..HEAD",
        "--",
      ]),
      command(root, ["diff", "--no-ext-diff", "--shortstat", remoteHead + base + "...HEAD", "--"]),
    ],
    { concurrency: 4 },
  );
  const count = (unit: RegExp) => Number(unit.exec(stat)?.[1] ?? 0);
  return {
    branch,
    head: head.trim(),
    commits: log
      .split("\0")
      .filter((entry) => entry.trim())
      .map((entry) => {
        const [subject, ...body] = entry.split("\n");
        return { subject, body: body.join("\n").trim() };
      }),
    files: count(/(\d+) files? changed/),
    additions: count(/(\d+) insertion/),
    deletions: count(/(\d+) deletion/),
  };
});
export const comparison = gitMethod(comparisonEffect);

const templates = /^(\.github\/|docs\/)?pull_request_template(\.(md|txt))?$/i;
/** What a description of the pull request is written from: the committed changes against a base. */
export const branchChangesEffect = Effect.fn("Git.branchChanges")(function* (
  root: string,
  base: string,
  limit: number,
) {
  const { branch, head, commits } = yield* comparisonEffect(root, base);
  const top = (yield* command(root, ["rev-parse", "--show-toplevel"])).trimEnd();
  const range = remoteHead + base + "..." + head;
  const [names, tree] = yield* Effect.all(
    [
      command(top, ["diff", "--no-ext-diff", "--name-status", "-z", "-M", range, "--"]),
      command(top, ["ls-tree", "-z", "--name-only", head, "./", ".github/", "docs/"]),
    ],
    { concurrency: 2 },
  );
  const fields = names.split("\0");
  const entries: GitEntry[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++][0];
    const from = status === "R" || status === "C" ? fields[i++] : undefined;
    entries.push({ status, from, path: fields[i++] });
  }
  const described = yield* describeEntriesEffect(entries, limit, ({ path, from }) =>
    command(top, [...patchArgs, "-M", range, "--", ...(from ? [from] : []), path]),
  );
  const template = tree.split("\0").find((path) => templates.test(path));
  return {
    branch,
    commits,
    ...described,
    template: template && (yield* command(top, ["show", head + ":" + template])),
  };
});
export const branchChanges = gitMethod(branchChangesEffect);

/**
 * Pushes the checked out branch to the same name on origin and tracks it. Never forces, and never
 * pushes tags or other branches. With `branch`, creates and switches to that branch first.
 */
export const pushBranchEffect = Effect.fn("Git.pushBranch")(function* (
  root: string,
  head: string,
  branch?: string,
  signal?: AbortSignal,
) {
  let current = yield* currentBranch(root);
  if ((yield* command(root, ["rev-parse", "HEAD"])).trim() !== head)
    return yield* refused("git.publish", "The branch changed. Refresh and try again.");
  if (!(yield* command(root, ["remote"])).split(/\r?\n/).includes("origin"))
    return yield* refused("git.publish", "Add a Git remote named origin first.");
  if (branch !== undefined && branch !== current) {
    const valid = yield* command(root, ["check-ref-format", "--branch", branch]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (branch.startsWith("-") || valid.trim() !== branch)
      return yield* refused("git.publish", "Enter a valid branch name.");
    if ((yield* remoteBranchesEffect(root)).includes(branch))
      return yield* refused("git.publish", `origin already has a branch named ${branch}.`);
    yield* command(root, ["switch", "--quiet", "--create", branch]);
    current = branch;
  }
  if (!current) return yield* refused("git.publish", "Switch to a branch before pushing.");
  const ref = "refs/heads/" + current;
  const args = [
    "push",
    "--quiet",
    "--set-upstream",
    "--no-follow-tags",
    "--recurse-submodules=no",
    "origin",
    ref + ":" + ref,
  ];
  yield* command(root, args, undefined, false, signal).pipe(
    Effect.catch((failure) => {
      if (signal?.aborted) return refused("git.push", "The push was stopped.");
      const reason = failure.message;
      if (/non-fast-forward|fetch first/.test(reason))
        return refused(
          "git.push",
          `origin has commits on ${current} that you do not have. Pull them, then push again.`,
        );
      // Git can repeat the remote's address, which may hold a password.
      return refused("git.push", "Push failed. " + reason.replace(/\/\/[^/@\s]*@/g, "//"));
    }),
  );
});
export const pushBranch = gitMethod((...args: Parameters<typeof pushBranchEffect>) =>
  mutate(args[0], pushBranchEffect(...args)),
);
