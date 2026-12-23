import { git } from "./git";

const remoteHead = "refs/remotes/origin/";

/** The checked out branch, or "" on a detached HEAD. */
async function currentBranch(root: string) {
  return (await git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).catch(() => "")).trim();
}

/** The branches last fetched from origin. */
export async function remoteBranches(root: string) {
  const refs = await git(root, ["for-each-ref", "--format=%(refname)", remoteHead]);
  return refs
    .split(/\r?\n/)
    .filter((ref) => ref && ref !== remoteHead + "HEAD")
    .map((ref) => ref.slice(remoteHead.length));
}

/** What the checkout adds to a branch of origin. The oldest commit comes first. */
export async function comparison(root: string, base: string) {
  if (!(await remoteBranches(root)).includes(base))
    throw Error("Choose a branch of origin as the base.");
  const [branch, head, log, stat] = await Promise.all([
    currentBranch(root),
    git(root, ["rev-parse", "--verify", "HEAD^{commit}"]),
    git(root, [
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
    git(root, ["diff", "--no-ext-diff", "--shortstat", remoteHead + base + "...HEAD", "--"]),
  ]);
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
}

/**
 * Pushes the checked out branch to the same name on origin and tracks it. Never forces, and never
 * pushes tags or other branches. With `branch`, creates and switches to that branch first.
 */
export async function pushBranch(root: string, head: string, branch?: string) {
  let current = await currentBranch(root);
  if ((await git(root, ["rev-parse", "HEAD"])).trim() !== head)
    throw Error("The branch changed. Refresh and try again.");
  if (!(await git(root, ["remote"])).split(/\r?\n/).includes("origin"))
    throw Error("Add a Git remote named origin first.");
  if (branch !== undefined && branch !== current) {
    const valid = await git(root, ["check-ref-format", "--branch", branch]).catch(() => "");
    if (branch.startsWith("-") || valid.trim() !== branch) throw Error("Enter a valid branch name.");
    if ((await remoteBranches(root)).includes(branch))
      throw Error(`origin already has a branch named ${branch}.`);
    await git(root, ["switch", "--quiet", "--create", branch]);
    current = branch;
  }
  if (!current) throw Error("Switch to a branch before pushing.");
  const ref = "refs/heads/" + current;
  try {
    await git(root, [
      "push",
      "--quiet",
      "--set-upstream",
      "--no-follow-tags",
      "--recurse-submodules=no",
      "origin",
      ref + ":" + ref,
    ]);
  } catch (error) {
    const reason = (error as Error).message;
    if (/non-fast-forward|fetch first/.test(reason))
      throw Error(`origin has commits on ${current} that you do not have. Pull them, then push again.`);
    // Git can repeat the remote's address, which may hold a password.
    throw Error("Push failed. " + reason.replace(/\/\/[^/@\s]*@/g, "//"));
  }
}
