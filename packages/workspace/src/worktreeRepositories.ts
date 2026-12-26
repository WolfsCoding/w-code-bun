import { join } from "node:path";
import type { WorktreeStart } from "@w-code/contracts/worktree";
import { findRepositories, requireRepository } from "./repositories";
import { addNested, dropWorktree, git, openNested, type WorktreeOptions } from "./worktrees";

const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const branchesOf = async (root: string) =>
  lines(await git(root, "for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"));

/** The repositories inside a project that are no submodules of it, which Git checks out itself. */
async function others(root: string, ignored: readonly string[]) {
  const found = findRepositories(root, ignored);
  if (!found.length) return [];
  const submodules = new Set(
    (await git(root, "ls-files", "--stage", "-z"))
      .split("\0")
      .filter((row) => row.startsWith("160000 "))
      .map((row) => row.slice(row.indexOf("\t") + 1)),
  );
  return found.filter((path) => !submodules.has(path));
}

/** The repositories inside a project that a new worktree can take along. */
export async function joinable(root: string, ignored: readonly string[]) {
  const found: NonNullable<WorktreeStart["repositories"]> = [];
  for (const path of await others(root, ignored))
    try {
      const folder = join(root, path);
      await requireRepository(folder);
      await git(folder, "rev-parse", "--verify", "--quiet", "HEAD^{commit}");
      found.push({ path, branches: await branchesOf(folder) });
    } catch {
      // Without a commit there is nothing to check out.
    }
  return found;
}

/** The base branch of the thread where the repository has it, and its own default one elsewhere. */
async function baseFor(root: string, ref: string) {
  const branches = await branchesOf(root);
  const remote = await git(root, "symbolic-ref", "--quiet", "--short", "refs/remotes/origin/HEAD").catch(
    () => "",
  );
  const own = remote.trim().replace(/^origin\//, "");
  return [ref, own, "main", "master"].find((name) => branches.includes(name));
}

/**
 * Adds a worktree of each repository in `paths` at its place inside `folder`, a worktree of the
 * project just made. All get the same new branch. On a failure the ones added here go again.
 */
export async function addRepositories(
  root: string,
  folder: string,
  paths: readonly string[],
  {
    branch,
    ref,
    ...rest
  }: { branch: string; ref: string; ignored: readonly string[] } & {
    options?: WorktreeOptions;
  },
) {
  const known = await others(root, rest.ignored);
  const added: { home: string; place: string }[] = [];
  try {
    for (const path of new Set(paths)) {
      if (!known.includes(path)) throw Error(`There is no repository at ${path} anymore.`);
      const home = join(root, path);
      const place = join(folder, path);
      await requireRepository(home);
      if ((await branchesOf(home)).includes(branch))
        throw Error(`${path} already has a branch ${branch}.`);
      await addNested(home, place, branch, await baseFor(home, ref), rest.options, () =>
        added.push({ home, place }),
      );
    }
  } catch (error) {
    for (const { home, place } of added.reverse())
      await dropWorktree(home, place, branch).catch(() => {});
    throw error;
  }
}

/** Puts the repositories back that worked on `branch` in a worktree. Returns those that could not. */
export async function restoreRepositories(
  root: string,
  folder: string,
  branch: string,
  ignored: readonly string[],
) {
  const failed: string[] = [];
  if (!branch) return failed;
  for (const path of await others(root, ignored)) {
    const home = join(root, path);
    try {
      if ((await branchesOf(home)).includes(branch)) await openNested(home, join(folder, path), branch);
    } catch {
      failed.push(path);
    }
  }
  return failed;
}
