import { existsSync, statSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, rename, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { WorktreeLoss, WorktreeRemoval } from "@w-code/contracts/worktree";
import { pending } from "./git";
import { deleteTree, readTree, type Tree } from "./removeTree";
import { requireRepository } from "./repositories";
import { checkoutGit, checkouts, git, repository, same } from "./worktrees";

/** Whether `path` is `folder` or lies in it. */
export function inside(folder: string, path: string) {
  const rel = relative(folder, path);
  return rel === "" || (!isAbsolute(rel) && rel !== ".." && !rel.startsWith(".." + sep));
}
/** Names a folder itself, so another one made later at the same path is told apart. */
export function folderIdentity(path: string) {
  const { dev, ino } = statSync(path, { bigint: true });
  return dev + ":" + ino;
}

const shownCommits = 200;
const records = (text: string) => text.split("\0").filter(Boolean);

/** Commits `git log` finds with these arguments, the first ones by name. */
async function commitsOf(root: string, ...revisions: string[]) {
  const total = Number(await git(root, "rev-list", "--count", ...revisions, "--"));
  const text = total
    ? await git(root, "log", "--format=%H%x00%s", "-n", String(shownCommits), ...revisions, "--")
    : "";
  const commits = text
    .split("\n")
    .filter(Boolean)
    .map((line) => {
      const [hash, subject] = line.split("\0");
      return { hash, subject };
    });
  return { total, commits };
}

/** Git does not report edits to files marked assume-unchanged or skip-worktree. */
async function hiddenChanges(path: string) {
  const marked = records(await git(path, "ls-files", "-v", "-z"))
    .filter((row) => /^(?:[a-z]|S) /.test(row))
    .map((row) => row.slice(2))
    .filter((file) => existsSync(join(path, file)));
  const changed: string[] = [];
  for (const file of marked) {
    const [index, disk] = await Promise.all([
      git(path, "rev-parse", ":./" + file).catch(() => ""),
      git(path, "hash-object", "--", file).catch(() => "unreadable"),
    ]);
    if (index.trim() !== disk.trim()) changed.push(file);
  }
  return changed;
}

/** What a repository inside the worktree has that no remote does. Empty when it has nothing. */
async function ownWork(root: string, files: boolean) {
  try {
    const [status, commits, stash] = await Promise.all([
      files ? git(root, "status", "--porcelain", "--untracked-files=normal", "--ignored=matching") : "",
      git(root, "rev-list", "--count", "HEAD", "--branches", "--tags", "--not", "--remotes", "--"),
      git(root, "rev-parse", "--verify", "--quiet", "refs/stash").catch(() => ""),
    ]);
    return [
      status && "files no commit has",
      Number(commits) && Number(commits) + " commits no remote has",
      stash && "stashed changes",
    ]
      .filter(Boolean)
      .join(", ");
  } catch {
    return "could not be read";
  }
}

/** The Git folders of submodules, which live beside the worktree's own and go with it. */
async function moduleStores(folder: string): Promise<string[]> {
  const found: string[] = [];
  const names = await readdir(folder).catch((): string[] => []);
  if (names.includes("HEAD") && names.includes("objects")) {
    found.push(folder);
    return [...found, ...(await moduleStores(join(folder, "modules")))];
  }
  for (const name of names)
    if ((await lstat(join(folder, name))).isDirectory())
      found.push(...(await moduleStores(join(folder, name))));
  return found;
}

/**
 * A repository inside a worktree that is itself a worktree of one elsewhere. `home` is the main
 * checkout of that one, which keeps the branches and their commits. `note` is what would be lost.
 */
type Linked = { path: string; home: string; note: string };
async function linkedRepository(path: string, folder: string): Promise<Linked | undefined> {
  const root = join(path, folder);
  try {
    await requireRepository(root);
    const [admin, common] = (
      await git(
        root,
        ...["rev-parse", "--path-format=absolute", "--absolute-git-dir", "--git-common-dir"],
      )
    ).split(/\r?\n/);
    if (!same(dirname(resolve(admin)), join(common, "worktrees"))) return;
    const home = (await checkouts(root))[0].path;
    if (!existsSync(home) || inside(path, home) || inside(path, common)) return;
    const [status, commits, hidden] = await Promise.all([
      git(root, "status", "--porcelain", "--untracked-files=normal", "--ignored=matching"),
      git(root, "rev-list", "--count", "HEAD", "--not", "--branches", "--tags", "--remotes", "--"),
      hiddenChanges(root),
    ]);
    const note = [
      (status || hidden.length) && "files no commit has",
      Number(commits) &&
        Number(commits) + (Number(commits) === 1 ? " commit" : " commits") + " no branch has",
      pending.some((name) => existsSync(join(admin, name))) && "an unfinished merge or rebase",
      existsSync(join(admin, "locked")) && "a lock in Git",
    ];
    return { path: folder, home, note: note.filter(Boolean).join(", ") };
  } catch {
    // It is then treated as a repository of its own, which is never removed without a word.
    return;
  }
}

async function repositoriesIn(path: string, admin: string, tree: Tree, linked: Linked[]) {
  const found: WorktreeLoss["repositories"] = linked
    .filter((item) => item.note)
    .map(({ path, note }) => ({ path, note }));
  const read = new Set<string>();
  const submodules = new Set(
    records(await git(path, "ls-files", "--stage", "-z"))
      .filter((row) => row.startsWith("160000 "))
      .map((row) => row.slice(row.indexOf("\t") + 1)),
  );
  for (const folder of tree.repositories) {
    if (linked.some((item) => item.path === folder)) continue;
    const root = join(path, folder);
    const store = await git(root, "rev-parse", "--absolute-git-dir").catch(() => "");
    if (store) read.add(resolve(store.trim()));
    const note = await ownWork(root, true);
    // A clean submodule comes back from its remote. Any other repository is the user's own.
    if (note || !submodules.has(folder)) found.push({ path: folder, note });
  }
  for (const store of await moduleStores(join(admin, "modules"))) {
    if (read.has(resolve(store))) continue;
    const note = await ownWork(store, false);
    if (note) found.push({ path: relative(join(admin, "modules"), store), note });
  }
  return found;
}

type Reviewed = { loss: WorktreeLoss; tree: Tree; main: string; linked: Linked[] };

/**
 * Everything that removing the worktree at `path` would delete. `unsaved` names its files with
 * unsaved editor text, which `text` stands for in the fingerprint.
 */
export async function inspectWorktree(
  root: string,
  path: string,
  unsaved: { files: string[]; text: string } = { files: [], text: "" },
): Promise<Reviewed> {
  const common = await repository(root);
  const trees = await checkouts(root);
  const entry = trees.find((tree) => same(tree.path, path));
  if (!entry) throw Error("This folder is not a worktree of the project.");
  const loss: WorktreeLoss = {
    path,
    branch: entry.branch,
    head: entry.head,
    changes: [],
    untracked: [],
    ignored: [],
    repositories: [],
    unsaved: unsaved.files,
    commits: [],
    commitCount: 0,
    activity: 0,
    fingerprint: "",
  };
  const main = trees[0].path;
  const tree: Tree = { files: [], repositories: [], digest: "" };
  const blocked = (reason: string) => ({
    loss: { ...loss, blocked: reason },
    ...{ tree, main, linked: [] },
  });
  if (entry === trees[0]) return blocked("This is the main checkout of the project.");
  if (entry.locked) return blocked("Git has this worktree locked. Unlock it first.");
  if (entry.unavailable) return blocked("The folder of this worktree is missing.");
  if (trees.some((tree) => tree !== entry && inside(path, tree.path)))
    return blocked("Another worktree is inside this one. Remove that one first.");
  // The folder has to be the checkout Git lists, and not a link or a copy with the same .git.
  if (!same(await repository(path), common) || !(await lstat(join(path, ".git"))).isFile())
    return blocked("The folder no longer belongs to this repository.");
  const admin = resolve((await git(path, "rev-parse", "--absolute-git-dir")).trim());
  if (!same(dirname(admin), join(common, "worktrees")))
    return blocked("The folder no longer belongs to this repository.");
  if (pending.some((name) => existsSync(join(admin, name))))
    return blocked("Git is in the middle of a merge, rebase or similar here. Finish or abort it first.");

  const status = await git(
    path,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignored=matching",
    "--ignore-submodules=none",
  );
  const read = await readTree(path);
  const linked = (
    await Promise.all(read.repositories.map((folder) => linkedRepository(path, folder)))
  ).filter((item) => item !== undefined);
  // What is in one of these is told apart from the files of the worktree's own repository.
  const isLinked = (file: string) => linked.some((item) => (file + "/").startsWith(item.path + "/"));
  for (const row of records(status)) {
    const file = row.slice(3);
    const kind = row.slice(0, 2);
    if (isLinked(file.replace(/\/$/, ""))) continue;
    if (kind === "??") loss.untracked.push(file);
    else if (kind === "!!") {
      const held = file.endsWith("/")
        ? read.files.filter((item) => item.path.startsWith(file) && !isLinked(item.path))
        : read.files.filter((item) => item.path === file);
      const holds = linked.some((item) => item.path.startsWith(file));
      if (holds && !held.length) continue;
      loss.ignored.push({
        path: file,
        files: held.length,
        bytes: held.reduce((sum, item) => sum + item.bytes, 0),
      });
    } else loss.changes.push({ path: file, status: kind.trim() });
  }
  for (const file of await hiddenChanges(path))
    if (!loss.changes.some((change) => change.path === file))
      loss.changes.push({ path: file, status: "M" });
  loss.repositories = await repositoriesIn(path, admin, read, linked);
  const others = entry.branch ? ["--exclude=" + entry.branch, "--branches"] : ["--branches"];
  const only = await commitsOf(path, entry.head, "--not", ...others, "--tags", "--remotes");
  loss.commits = only.commits;
  loss.commitCount = only.total;
  loss.activity = read.files.reduce((latest, file) => Math.max(latest, file.modified), 0);
  const { fingerprint: _, activity: __, ...facts } = loss;
  loss.fingerprint = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([facts, status, read.digest, unsaved.text]))
    .digest("hex");
  return { loss, tree: read, main, linked };
}

/** Another program can hold the folder for a moment, such as a virus scanner. */
async function move(from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    try {
      return await rename(from, to);
    } catch (error) {
      if (attempt === 5) throw error;
      await Bun.sleep(100 * attempt);
    }
  }
}

/**
 * Removes a reviewed worktree. The folder is first moved aside in one step, which Windows
 * refuses while a program uses anything in it, and compared again there. Until Git has let go of
 * the worktree everything is put back on a failure. Returns what could not be cleaned up.
 */
export async function removeWorktree(
  { loss, tree, main, linked }: Reviewed,
  { fingerprint, deleteBranch }: WorktreeRemoval,
  /** Told where the folder went before it moves, so a crash cannot lose it. */
  setAside: (aside: string) => void,
) {
  const { path, branch, head } = loss;
  if (loss.blocked) throw Error(loss.blocked);
  if (loss.fingerprint !== fingerprint)
    throw Error("This worktree has changed since you reviewed it. Check what would be lost again.");
  const aside = path + ".removing-" + crypto.randomUUID().slice(0, 8);
  setAside(aside);
  try {
    await move(path, aside);
  } catch {
    throw Error(
      "The folder is in use by another program, so nothing was removed. Close what uses it and try again.",
    );
  }
  try {
    const [moved, entry] = await Promise.all([
      readTree(aside),
      checkouts(main).then((trees) => trees.find((item) => same(item.path, path))),
    ]);
    if (moved.digest !== tree.digest || entry?.head !== head || entry.branch !== branch)
      throw Error("Something wrote to this worktree while it was being removed. It was put back.");
    // The folder is gone from its place, so Git only drops its record of it.
    await git(main, "worktree", "remove", "--force", "--", path);
  } catch (error) {
    await move(aside, path).catch(() => {
      throw Error("The worktree could not be put back. Its files are in " + aside);
    });
    throw error;
  }
  const problems: string[] = [];
  for (const item of linked)
    await git(item.home, "worktree", "remove", "--force", "--", join(path, item.path)).catch(() => {
      problems.push(`Git still lists the worktree of ${item.path}. Run git worktree prune there.`);
    });
  // Before the branch, as Git needs room for a file to delete that and a full disk has none until now.
  await deleteTree(aside).catch(() => {
    problems.push("Some files could not be deleted. They are in " + aside);
  });
  if (deleteBranch && branch)
    try {
      const tip = await git(main, "rev-parse", "--verify", "refs/heads/" + branch);
      if (tip.trim() !== head) throw Error();
      await git(main, "branch", "-D", "--", branch);
    } catch {
      problems.push("The branch " + branch + " was kept.");
    }
  // The folder W Code made for this project's worktrees goes with the last one.
  if (dirname(path).endsWith(".wc-worktrees")) await rmdir(dirname(path)).catch(() => {});
  return problems.join(" ") || undefined;
}

/** The ignored `node_modules` folders of a worktree, which its package manager can install again. */
export const installedPackages = ({ loss, tree }: Reviewed) =>
  loss.ignored
    .map(({ path }) => path)
    .filter((path) => /(^|\/)node_modules\/$/.test(path))
    .filter((path) => !tree.repositories.some((folder) => (folder + "/").startsWith(path)))
    .map((path) => {
      const own = tree.files.filter((file) => file.path.startsWith(path) && !file.shared);
      return { path, frees: own.reduce((sum, file) => sum + file.bytes, 0) };
    });

const packagesAside = (root: string) => root + ".packages";
/** Finishes what `deletePackages` did not get to. */
export const sweepPackages = async (root: string) =>
  existsSync(packagesAside(root)) && deleteTree(packagesAside(root));
/** Each folder moves aside in one step first, so one that a program uses stays whole. */
export async function deletePackages(root: string, folders: string[]) {
  for (const folder of folders) {
    await sweepPackages(root);
    await move(join(root, folder), packagesAside(root));
  }
  await sweepPackages(root);
}

/** Finishes a removal that ended with the app. Until Git let go, the folder goes back. */
export async function finishRemoval(root: string, path: string, aside: string) {
  if (!existsSync(aside) || existsSync(path)) return;
  if ((await checkouts(root)).some((tree) => same(tree.path, path))) await move(aside, path);
  else await deleteTree(aside);
}

/** Makes a removed worktree again, at the same path and from the same branch. */
export async function restoreWorktree(root: string, path: string, branch: string, head: string) {
  await repository(root);
  if (existsSync(path)) throw Error("There is a folder at " + path + " already.");
  const parent = dirname(path);
  await mkdir(parent, { recursive: true });
  if (!same(await realpath(parent), parent)) throw Error("Worktree directory must not be a link.");
  const exists =
    branch &&
    (await git(root, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch).catch(() => ""));
  const target = exists ? [branch] : [head];
  const how = exists ? [] : branch ? ["-b", branch] : ["--detach"];
  try {
    await checkoutGit(root, "worktree", "add", ...how, "--", path, ...target);
  } catch (error) {
    const reason = String((error as { stderr?: string }).stderr ?? "").trim();
    throw Error("The worktree could not be restored. " + reason.replace(/^.*fatal: /s, ""));
  }
  return realpath(path);
}
