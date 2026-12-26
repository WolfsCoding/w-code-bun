import type { GitEntry } from "@w-code/contracts";
import type { PublishState } from "@w-code/contracts/publish";
import { describeEntries, git, patchArgs } from "./git";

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

/** The default branch of origin, as last fetched. */
async function defaultBase(root: string) {
  const remote = await git(root, ["symbolic-ref", "--quiet", remoteHead + "HEAD"]).catch(() => "");
  for (const ref of [remote.trim(), remoteHead + "main", remoteHead + "master"]) {
    const commit = ref + "^{commit}";
    const found =
      ref &&
      (await git(root, ["rev-parse", "--verify", "--quiet", "--end-of-options", commit]).catch(
        () => "",
      ));
    if (found) return ref;
  }
}

/** What decides where the commits of the checked out branch can go. Asks no other computer. */
export async function publishState(root: string): Promise<Omit<PublishState, "pulls">> {
  const [remotes, base] = await Promise.all([git(root, ["remote"]), defaultBase(root)]);
  const origin = remotes.split(/\r?\n/).includes("origin");
  if (!origin || !base?.startsWith(remoteHead)) return { origin, beyond: 0 };
  const count = await git(root, ["rev-list", "--count", base + "..HEAD", "--"]).catch(() => "0");
  return { origin, main: base.slice(remoteHead.length), beyond: Number(count) };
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

const templates = /^(\.github\/|docs\/)?pull_request_template(\.(md|txt))?$/i;
/** What a description of the pull request is written from: the committed changes against a base. */
export async function branchChanges(root: string, base: string, limit: number) {
  const { branch, head, commits } = await comparison(root, base);
  const top = (await git(root, ["rev-parse", "--show-toplevel"])).trimEnd();
  const range = remoteHead + base + "..." + head;
  const [names, tree] = await Promise.all([
    git(top, ["diff", "--no-ext-diff", "--name-status", "-z", "-M", range, "--"]),
    git(top, ["ls-tree", "-z", "--name-only", head, "./", ".github/", "docs/"]),
  ]);
  const fields = names.split("\0");
  const entries: GitEntry[] = [];
  for (let i = 0; i + 1 < fields.length;) {
    const status = fields[i++][0];
    const from = status === "R" || status === "C" ? fields[i++] : undefined;
    entries.push({ status, from, path: fields[i++] });
  }
  const described = await describeEntries(entries, limit, ({ path, from }) =>
    git(top, [...patchArgs, "-M", range, "--", ...(from ? [from] : []), path]),
  );
  const template = tree.split("\0").find((path) => templates.test(path));
  return {
    branch,
    commits,
    ...described,
    template: template && (await git(top, ["show", head + ":" + template])),
  };
}

/**
 * Pushes the checked out branch to the same name on origin and tracks it. Never forces, and never
 * pushes tags or other branches. With `branch`, creates and switches to that branch first.
 */
export async function pushBranch(root: string, head: string, branch?: string, signal?: AbortSignal) {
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
    const args = [
      "push",
      "--quiet",
      "--set-upstream",
      "--no-follow-tags",
      "--recurse-submodules=no",
      "origin",
      ref + ":" + ref,
    ];
    await git(root, args, undefined, false, signal);
  } catch (error) {
    if (signal?.aborted) throw Error("The push was stopped.");
    const reason = (error as Error).message;
    if (/non-fast-forward|fetch first/.test(reason))
      throw Error(`origin has commits on ${current} that you do not have. Pull them, then push again.`);
    // Git can repeat the remote's address, which may hold a password.
    throw Error("Push failed. " + reason.replace(/\/\/[^/@\s]*@/g, "//"));
  }
}
