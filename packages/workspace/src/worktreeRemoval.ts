import { Context, Effect, Exit, Layer } from "effect";
import { attempt, io, refused, workspaceMethod, type WorkspaceError } from "./effects";
import { existsSync, statSync } from "node:fs";
import { lstat, mkdir, readdir, realpath, rename, rmdir } from "node:fs/promises";
import { dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import type { WorktreeLoss, WorktreeRemoval } from "@w-code/contracts/worktree";
import { pending } from "./git";
import { deleteTree, readTree, type Tree } from "./removeTree";
import { requireRepository } from "./repositories";
import { Worktrees, checkouts, git, same } from "./worktrees";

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
const inspect = Effect.fn("WorktreeRemoval.inspect")(function* (
  root: string,
  path: string,
  unsaved: { files: string[]; text: string } = { files: [], text: "" },
) {
  const common = yield* Worktrees.live.repository(root);
  const trees = yield* Worktrees.live.checkouts(root);
  const entry = trees.find((tree) => same(tree.path, path));
  if (!entry) return yield* refused("worktree.inspect", "This folder is not a worktree of the project.");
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
  const blocked = (reason: string): Reviewed => ({
    loss: { ...loss, blocked: reason },
    ...{ tree, main, linked: [] },
  });
  if (entry === trees[0]) return blocked("This is the main checkout of the project.");
  if (entry.locked) return blocked("Git has this worktree locked. Unlock it first.");
  if (entry.unavailable) return blocked("The folder of this worktree is missing.");
  if (trees.some((tree) => tree !== entry && inside(path, tree.path)))
    return blocked("Another worktree is inside this one. Remove that one first.");
  // The folder has to be the checkout Git lists, and not a link or a copy with the same .git.
  if (
    !same(yield* Worktrees.live.repository(path), common) ||
    !(yield* io("worktree.stat", () => lstat(join(path, ".git")))).isFile()
  )
    return blocked("The folder no longer belongs to this repository.");
  const admin = resolve((yield* Worktrees.live.git(path, "rev-parse", "--absolute-git-dir")).trim());
  if (!same(dirname(admin), join(common, "worktrees")))
    return blocked("The folder no longer belongs to this repository.");
  if (pending.some((name) => existsSync(join(admin, name))))
    return blocked("Git is in the middle of a merge, rebase or similar here. Finish or abort it first.");

  const status = yield* Worktrees.live.git(
    path,
    "status",
    "--porcelain=v1",
    "-z",
    "--no-renames",
    "--untracked-files=all",
    "--ignored=matching",
    "--ignore-submodules=none",
  );
  const read = yield* io("worktree.readTree", () => readTree(path));
  const linked = (yield* Effect.forEach(
    read.repositories,
    (folder) => io("worktree.linked", () => linkedRepository(path, folder)),
    { concurrency: 4 },
  )).filter((item) => item !== undefined);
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
  for (const file of yield* io("worktree.hidden", () => hiddenChanges(path)))
    if (!loss.changes.some((change) => change.path === file))
      loss.changes.push({ path: file, status: "M" });
  loss.repositories = yield* io("worktree.repositories", () =>
    repositoriesIn(path, admin, read, linked),
  );
  const others = entry.branch ? ["--exclude=" + entry.branch, "--branches"] : ["--branches"];
  const only = yield* io("worktree.commits", () =>
    commitsOf(path, entry.head, "--not", ...others, "--tags", "--remotes"),
  );
  loss.commits = only.commits;
  loss.commitCount = only.total;
  loss.activity = read.files.reduce((latest, file) => Math.max(latest, file.modified), 0);
  const { fingerprint: _, activity: __, ...facts } = loss;
  loss.fingerprint = new Bun.CryptoHasher("sha256")
    .update(JSON.stringify([facts, status, read.digest, unsaved.text]))
    .digest("hex");
  return { loss, tree: read, main, linked };
});
export const inspectWorktree = workspaceMethod(inspect);

/** Another program can hold the folder for a moment, such as a virus scanner. */
const move = Effect.fn("WorktreeRemoval.move")(function* (from: string, to: string) {
  for (let attempt = 1; ; attempt++) {
    const moved = yield* Effect.exit(io("worktree.rename", () => rename(from, to)));
    if (Exit.isSuccess(moved)) return;
    if (attempt === 5) return yield* Effect.failCause(moved.cause);
    yield* Effect.sleep(100 * attempt);
  }
});

/**
 * Removes a reviewed worktree. The folder is first moved aside in one step, which Windows
 * refuses while a program uses anything in it, and compared again there. Until Git has let go of
 * the worktree everything is put back on a failure. Returns what could not be cleaned up.
 */
const remove = Effect.fn("WorktreeRemoval.remove")(function* (
  { loss, tree, main, linked }: Reviewed,
  { fingerprint, deleteBranch }: WorktreeRemoval,
  /** Told where the folder went before it moves, so a crash cannot lose it. */
  setAside: (aside: string) => void,
) {
  const { path, branch, head } = loss;
  if (loss.blocked) return yield* refused("worktree.remove", loss.blocked);
  if (loss.fingerprint !== fingerprint)
    return yield* refused(
      "worktree.remove",
      "This worktree has changed since you reviewed it. Check what would be lost again.",
    );
  const aside = path + ".removing-" + crypto.randomUUID().slice(0, 8);
  yield* attempt("worktree.recordAside", () => setAside(aside));
  const trees = Worktrees.live;
  // Until Git drops the record, failure must put the original folder back.
  const removal = yield* Effect.acquireUseRelease(
    move(path, aside).pipe(
      Effect.catch(() =>
        refused(
          "worktree.move",
          "The folder is in use by another program, so nothing was removed. Close what uses it and try again.",
        ),
      ),
    ),
    () =>
      Effect.gen(function* () {
        const [moved, entries] = yield* Effect.all(
          [io("worktree.review", () => readTree(aside)), trees.checkouts(main)],
          { concurrency: 2 },
        );
        const entry = entries.find((item) => same(item.path, path));
        if (moved.digest !== tree.digest || entry?.head !== head || entry.branch !== branch)
          return yield* refused(
            "worktree.review",
            "Something wrote to this worktree while it was being removed. It was put back.",
          );
        yield* trees.git(main, "worktree", "remove", "--force", "--", path);
      }).pipe(Effect.exit),
    (_, exit) =>
      Exit.isSuccess(exit) && Exit.isSuccess(exit.value)
        ? Effect.void
        : move(aside, path).pipe(
            Effect.catch(() =>
              refused(
                "worktree.rollback",
                "The worktree could not be put back. Its files are in " + aside,
              ),
            ),
          ),
  );
  // A rollback failure must report where the files actually are, ahead of the original failure.
  if (Exit.isFailure(removal)) return yield* Effect.failCause(removal.cause);
  const problems: string[] = [];
  for (const item of linked) {
    if (
      !(yield* Effect.isSuccess(
        trees.git(item.home, "worktree", "remove", "--force", "--", join(path, item.path)),
      ))
    )
      problems.push(`Git still lists the worktree of ${item.path}. Run git worktree prune there.`);
  }
  // Release disk space before asking Git to lock and delete a branch.
  if (!(yield* Effect.isSuccess(io("worktree.delete", () => deleteTree(aside)))))
    problems.push("Some files could not be deleted. They are in " + aside);
  if (deleteBranch && branch) {
    const tip = yield* trees
      .git(main, "rev-parse", "--verify", "refs/heads/" + branch)
      .pipe(Effect.orElseSucceed(() => ""));
    if (tip.trim() !== head || !(yield* Effect.isSuccess(trees.git(main, "branch", "-D", "--", branch))))
      problems.push("The branch " + branch + " was kept.");
  }
  if (dirname(path).endsWith(".wc-worktrees"))
    yield* Effect.ignore(io("worktree.rmdir", () => rmdir(dirname(path))));
  return problems.join(" ") || undefined;
}, Effect.uninterruptible);
export const removeWorktree = workspaceMethod(remove);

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

/** Only caches explicitly marked disposable by their tool, in ignored, untracked directories. */
export async function buildCaches({ loss, tree }: Reviewed) {
  const caches: { path: string; frees: number }[] = [];
  for (const { path } of loss.ignored) {
    if (
      !path.endsWith("/") ||
      /(^|\/)node_modules\//.test(path) ||
      tree.repositories.some((folder) => (folder + "/").startsWith(path))
    )
      continue;
    const tag = join(loss.path, path, "CACHEDIR.TAG");
    if (!tree.files.some((file) => file.path === path + "CACHEDIR.TAG")) continue;
    const stat = await lstat(tag);
    if (
      !stat.isFile() ||
      stat.size > 4096 ||
      !(await Bun.file(tag).text()).startsWith("Signature: 8a477f597d28d172789f06886806bc55")
    )
      continue;
    if ((await git(loss.path, "--literal-pathspecs", "ls-tree", "-z", "HEAD", "--", path)).length)
      continue;
    const own = tree.files.filter((file) => file.path.startsWith(path) && !file.shared);
    caches.push({ path, frees: own.reduce((sum, file) => sum + file.bytes, 0) });
  }
  return caches;
}

const packagesAside = (root: string) => root + ".packages";
/** Finishes what `deletePackages` did not get to. */
const sweep = (root: string) =>
  Effect.suspend((): Effect.Effect<void | false, WorkspaceError> =>
    existsSync(packagesAside(root))
      ? io("worktree.sweep", () => deleteTree(packagesAside(root)))
      : Effect.succeed(false as const),
  );
export const sweepPackages = workspaceMethod(sweep);
/** Each folder moves aside in one step first, so one that a program uses stays whole. */
const free = Effect.fn("WorktreeRemoval.free")(function* (root: string, folders: string[]) {
  for (const folder of folders) {
    const path = join(root, folder);
    if (
      !inside(root, path) ||
      same(root, path) ||
      !same(yield* io("worktree.cache", () => realpath(path)), path)
    )
      return yield* refused("worktree.cache", "A cache folder leads outside the worktree.");
    yield* sweep(root);
    yield* move(path, packagesAside(root));
  }
  yield* sweep(root);
}, Effect.uninterruptible);
export const deletePackages = workspaceMethod(free);

/** Finishes a removal that ended with the app. Until Git let go, the folder goes back. */
const finish = Effect.fn("WorktreeRemoval.finish")(function* (
  root: string,
  path: string,
  aside: string,
) {
  if (!existsSync(aside) || existsSync(path)) return;
  if ((yield* Worktrees.live.checkouts(root)).some((tree) => same(tree.path, path)))
    yield* move(aside, path);
  else yield* io("worktree.delete", () => deleteTree(aside));
}, Effect.uninterruptible);
export const finishRemoval = workspaceMethod(finish);

/** Makes a removed worktree again, at the same path and from the same branch. */
const restore = Effect.fn("WorktreeRemoval.restore")(function* (
  root: string,
  path: string,
  branch: string,
  head: string,
) {
  const trees = Worktrees.live;
  yield* trees.repository(root);
  if (existsSync(path))
    return yield* refused("worktree.restore", "There is a folder at " + path + " already.");
  const parent = dirname(path);
  yield* io("worktree.mkdir", () => mkdir(parent, { recursive: true }));
  if (!same(yield* io("worktree.realpath", () => realpath(parent)), parent))
    return yield* refused("worktree.restore", "Worktree directory must not be a link.");
  const exists =
    branch &&
    (yield* trees
      .git(root, "rev-parse", "--verify", "--quiet", "refs/heads/" + branch)
      .pipe(Effect.orElseSucceed(() => "")));
  const target = exists ? [branch] : [head];
  const how = exists ? [] : branch ? ["-b", branch] : ["--detach"];
  yield* trees.checkout(root, "worktree", "add", ...how, "--", path, ...target).pipe(
    Effect.catch(({ cause }) => {
      const reason = String((cause as { stderr?: string }).stderr ?? "").trim();
      return refused(
        "worktree.restore",
        "The worktree could not be restored. " + reason.replace(/^.*fatal: /s, ""),
      );
    }),
  );
  return yield* io("worktree.realpath", () => realpath(path));
});
export const restoreWorktree = workspaceMethod(restore);

const operations = { inspect, remove, sweep, free, finish, restore };
export class WorktreeRemovalService extends Context.Service<WorktreeRemovalService, typeof operations>()(
  "w-code/WorktreeRemoval",
) {
  static layer = Layer.succeed(WorktreeRemovalService, operations);
  static live = operations;
}
