import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { Worktree, WorktreeCatalog, WorktreeRequest } from "@w-code/contracts";
import type { WorktreeStart } from "@w-code/contracts/worktree";
import type { Preferences } from "@w-code/preferences";
import { mainBranch } from "./branches";
import { gitProgram } from "./gitProgram";

const execute = promisify(execFile);
export const same = (left: string, right: string) => relative(left, right) === "";

export const git = (root: string, ...args: string[]) => run(root, args);
// Only a fetch the user turned on or asked for may reach a remote. "file" stays out of submodule
// clones, as in Git's own default for them.
export const remoteGit = (root: string, ...args: string[]) => network(root, remotes + ":file", ...args);
const network = (root: string, protocols: string, ...args: string[]) => run(root, args, protocols);
const remotes = "http:https:ssh:git";

async function run(root: string, args: string[], protocols = "", input?: string) {
  // A launch from another checkout or a Git hook must not redirect this operation.
  const env = Object.fromEntries(
    Object.entries(process.env).filter(
      ([key]) => !/^GIT_/i.test(key) || (protocols && /^GIT_SSH/i.test(key)),
    ),
  );
  const [command, part] = args[0] === "-c" ? args.slice(2) : args;
  const work = execute(
    gitProgram(),
    [
      "--no-optional-locks",
      "-c",
      "core.fsmonitor=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "submodule.recurse=false",
      ...args,
    ],
    {
      cwd: root,
      timeout:
        protocols || part === "add" || ["status", "switch", "merge", "checkout"].includes(command)
          ? 120000
          : 10000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...env,
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: protocols,
        GIT_LFS_SKIP_SMUDGE: "1",
      },
    },
  );
  if (input !== undefined) work.child.stdin?.end(input);
  return (await work).stdout;
}

/** Writes a checkout with one process per core, unless the user told Git how many to use. */
export async function checkoutGit(root: string, ...args: string[]) {
  const chosen = await git(root, "config", "--get", "checkout.workers").catch(() => "");
  return git(root, ...(chosen ? [] : ["-c", "checkout.workers=0"]), ...args);
}

export async function repository(root: string) {
  const [top, common] = await Promise.all([
    git(root, "rev-parse", "--show-toplevel"),
    git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
  ]);
  if (!same(top.replace(/\r?\n$/, ""), root) || !same(await realpath(root), root))
    throw Error("Open the Git repository root to use worktrees.");
  return realpath(common.replace(/\r?\n$/, ""));
}

/** Locks a worktree that was made before its thread is sent. Nothing lists it while it says this. */
const AHEAD = "W Code made this for a thread that is not sent yet";

// As in W Code's project.ts, use NUL records to preserve whitespace and non-ASCII paths.
const records = async (root: string) =>
  (await git(root, "worktree", "list", "--porcelain", "-z"))
    .split("\0\0")
    .filter(Boolean)
    .map((record) => record.split("\0"));

export async function checkouts(root: string) {
  return (await records(root))
    .filter((fields) => !fields.includes("locked " + AHEAD))
    .map((fields): Worktree => {
      const field = (name: string) =>
        fields.find((item) => item.startsWith(name + " "))?.slice(name.length + 1);
      const path = normalize(field("worktree") ?? "");
      const head = field("HEAD") ?? "";
      const missing = fields.some((item) => /^prunable( |$)/.test(item));
      return {
        path,
        head,
        branch: field("branch")?.replace(/^refs\/heads\//, "") ?? "",
        current: same(path, root),
        locked: fields.some((item) => /^locked( |$)/.test(item)),
        unavailable: !isAbsolute(path) || missing || fields.includes("bare"),
        status: missing ? "Missing" : "Unavailable",
      };
    });
}

/** Every folder this repository is checked out in. */
export const worktreePaths = async (root: string) =>
  (await checkouts(root)).filter((tree) => !tree.unavailable).map((tree) => tree.path);

export const worktreeBranches = async (root: string) =>
  Object.fromEntries((await checkouts(root)).map((tree) => [tree.path, tree.branch]));

export async function worktrees(root: string): Promise<WorktreeCatalog> {
  const common = await repository(root);
  const result = await catalog(root);
  // Match W Code's manage() and isDirty(). Limit Git processes on projects with many checkouts.
  const queue = result.trees.filter((tree) => !tree.unavailable);
  async function inspect() {
    for (let tree = queue.pop(); tree; tree = queue.pop()) {
      try {
        if (!tree.current && !same(await repository(tree.path), common)) {
          tree.unavailable = true;
          continue;
        }
        tree.status = tree.locked
          ? "Locked"
          : (await git(tree.path, "status", "--porcelain", "-z", "--untracked-files=normal"))
            ? "Modified"
            : "Clean";
      } catch {
        tree.unavailable = true;
      }
    }
  }
  await Promise.all(Array.from({ length: Math.min(4, queue.length) }, inspect));
  return result;
}

export async function catalog(root: string): Promise<WorktreeCatalog> {
  const [trees, refs] = await Promise.all([
    checkouts(root),
    git(root, "for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads/"),
  ]);
  const bases = refs
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => {
      const [ref, commit] = row.split("\0");
      return { ref: ref.slice("refs/heads/".length), commit };
    });
  return { trees, bases };
}

/** Unlike `worktrees`, this does not look into every checkout. */
export async function worktreeStart(root: string): Promise<WorktreeStart | null> {
  if (!existsSync(join(root, ".git"))) return null;
  await repository(root);
  const [{ trees, bases }, { remotes, head }] = await Promise.all([catalog(root), remoteBases(root)]);
  if (!bases.length) return null;
  const known = (name?: string) => bases.find(({ ref }) => ref === name)?.ref;
  const current = trees.find((tree) => tree.current)?.branch;
  return {
    bases,
    remotes,
    base: known(head) ?? mainBranch(bases.map(({ ref }) => ref)) ?? known(current) ?? bases[0].ref,
    trees: trees.filter((tree) => !tree.unavailable).map(({ path, branch }) => ({ path, branch })),
  };
}

/** The branches of the remotes as last fetched, and the default one of origin. */
async function remoteBases(root: string) {
  const fields = "%(refname:lstrip=2)%00%(objectname)%00%(symref:lstrip=3)";
  const rows = (await git(root, "for-each-ref", "--format=" + fields, "refs/remotes/"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => row.split("\0"));
  return {
    remotes: rows.filter(([, , alias]) => !alias).map(([ref, commit]) => ({ ref, commit })),
    head: rows.find(([ref, , alias]) => alias && ref === "origin/HEAD")?.[2],
  };
}

async function verified(root: string, path: string, common: string) {
  const entry = (await checkouts(root)).find((tree) => tree.path === path && !tree.unavailable);
  if (!entry || !same(await repository(path), common))
    throw Error("Choose an available worktree from this repository.");
  return realpath(path);
}

export async function fetchRemote(root: string) {
  try {
    await network(root, remotes + ":file", "fetch", "--quiet", "--no-recurse-submodules");
  } catch (error) {
    // Git can repeat the remote's address, which may hold a password.
    const reason = String((error as { stderr?: string }).stderr ?? "").replace(/\/\/[^/@\s]*@/g, "//");
    throw Error("Fetch failed. " + (reason.trim() || "Check your connection."));
  }
}

// The tracked branch, else the same name on origin. Undefined when the remote has neither.
async function remoteCommit(root: string, branch: string) {
  const fields = "%(upstream:remotename)%00%(upstream:remoteref)";
  const [local, known] = await Promise.all([
    git(root, "for-each-ref", "--format=" + fields, "refs/heads/" + branch),
    git(root, "remote").then((names) => names.split(/\r?\n/).filter(Boolean)),
  ]);
  const [tracked, trackedRef] = local.replace(/\r?\n$/, "").split("\0");
  // Without a local branch of this name it is one of a remote, such as "origin/main".
  const holder = local ? undefined : known.find((name) => branch.startsWith(name + "/"));
  const remote = holder ?? (tracked || "origin");
  const ref = trackedRef || "refs/heads/" + (holder ? branch.slice(holder.length + 1) : branch);
  if (remote !== "." && !known.includes(remote)) return;
  try {
    // ls-remote names the commit without a shared FETCH_HEAD, which a second fetch can replace.
    const rows = await network(root, remotes + ":file", "ls-remote", remote, ref);
    const commit = rows
      .split(/\r?\n/)
      .find((row) => row.endsWith("\t" + ref))
      ?.split("\t")[0];
    if (!commit) return;
    await network(
      root,
      remotes + ":file",
      "fetch",
      "--quiet",
      "--no-recurse-submodules",
      "--no-write-fetch-head",
      remote,
      ref,
    );
    return (await git(root, "rev-parse", "--verify", commit + "^{commit}")).trim();
  } catch {
    throw Error(
      `Could not fetch ${branch} from ${remote}. Check your connection, or turn off Start from remote.`,
    );
  }
}

async function worktreeParent(main: string, folder: string) {
  if (!folder) {
    const parent = join(dirname(main), basename(main) + ".wc-worktrees");
    await mkdir(parent, { recursive: true });
    if (!same(await realpath(parent), parent)) throw Error("Worktree directory must not be a link.");
    return parent;
  }
  const expanded = folder.replace(/^~(?=$|[\\/])/, () => homedir());
  if (!isAbsolute(expanded))
    throw Error("Set Worktree location to a full path, such as D:\\worktrees or ~/worktrees.");
  await mkdir(expanded, { recursive: true });
  // The chosen folder may be a link. The one created inside it may not.
  const parent = join(await realpath(expanded), basename(main));
  await mkdir(parent, { recursive: true });
  if (!same(await realpath(parent), parent)) throw Error("Worktree directory must not be a link.");
  return parent;
}

export type WorktreeOptions = Pick<
  Preferences,
  "worktreeFolder" | "worktreeFromRemote" | "worktreeSubmodules"
> & {
  /** Which files a new worktree gets, in the syntax of .gitignore. */
  sparsePatterns?: string;
};
export async function resolveWorktree(
  root: string,
  request: WorktreeRequest,
  options?: WorktreeOptions,
  /** Told about a new worktree as soon as it exists, even if its submodules fail later. */
  created?: (root: string, commit: string) => void,
  /** Puts the branch in a worktree that was made ahead at this commit, if there is one. */
  ahead?: (commit: string) => Promise<string | undefined>,
) {
  const common = await repository(root);
  if (request?.kind === "open") return verified(root, request.path, common);
  if (request?.kind !== "create") throw Error("Invalid worktree request.");
  const { branch, ref, commit } = request;
  if (typeof branch !== "string" || !branch || /^(-|@\{)/.test(branch) || branch.includes("\0"))
    throw Error("Enter a valid branch name.");
  const { trees, bases } = await catalog(root);
  const from = [...bases, ...(await remoteBases(root)).remotes].find((base) => base.ref === ref);
  if (!from || from.commit !== commit)
    throw Error("Base branch changed or unavailable. Refresh worktrees and choose it again.");
  if (bases.some((base) => base.ref === branch)) throw Error("That branch already exists.");
  await git(root, "check-ref-format", "--branch", branch).catch(() => {
    throw Error("Enter a valid Git branch name.");
  });
  // Derive the location from the verified main checkout and the saved setting, never from
  // the request or branch.
  const main = await verified(root, trees[0].path, common);
  const start = (options?.worktreeFromRemote && (await remoteCommit(root, ref))) || commit;
  const early = await ahead?.(start);
  if (early) {
    created?.(early, start);
    return verified(root, early, common);
  }
  // Pin to a commit. Never reset a branch or remove partial work on failure.
  const folder = await freshFolder(main, options);
  return place(root, folder, common, ["-b", branch], start, options, (folder) =>
    created?.(folder, start),
  );
}
const freshFolder = async (main: string, options?: WorktreeOptions) =>
  join(await worktreeParent(main, options?.worktreeFolder ?? ""), crypto.randomUUID().slice(0, 12));
async function place(
  root: string,
  folder: string,
  common: string,
  flags: string[],
  start: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  await add(root, folder, flags, start, options, created);
  return verified(root, folder, common);
}
async function add(
  root: string,
  folder: string,
  flags: string[],
  start: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  const sparse = options?.sparsePatterns;
  if (sparse !== undefined) flags = [...flags, "--no-checkout"];
  await checkoutGit(root, "worktree", "add", ...flags, "--", folder, start);
  created?.(await realpath(folder));
  if (sparse !== undefined)
    try {
      await run(folder, ["sparse-checkout", "set", "--no-cone", "--stdin"], "", sparse);
      await checkoutGit(folder, "checkout", "--quiet");
    } catch {
      throw Error(
        "The worktree was created, but its files could not be checked out with the sparse checkout patterns of the project.",
      );
    }
  const submodules = options?.worktreeSubmodules ?? "none";
  if (submodules !== "none")
    try {
      const depth = submodules === "recursive" ? ["--recursive"] : [];
      await network(folder, remotes, "submodule", "update", "--init", ...depth);
    } catch {
      throw Error(
        "The worktree was created, but its submodules could not be downloaded. Refresh to open it.",
      );
    }
}
/** Of a local branch, or of a remote one such as "origin/main". */
export async function branchCommit(root: string, branch: string) {
  const commit = (place: string) =>
    git(root, "rev-parse", "--verify", `refs/${place}/${branch}^{commit}`);
  return (await commit("heads").catch(() => commit("remotes"))).trim();
}
/** Makes a worktree without a branch while the message that will use it is written. */
export async function makeAhead(
  root: string,
  base: { ref: string; commit: string },
  options: WorktreeOptions,
  /** Told about the folder before it is there, so that it can be removed after a crash. */
  planned: (folder: string) => void,
) {
  const common = await repository(root);
  const main = await verified(root, (await checkouts(root))[0].path, common);
  const start = (options.worktreeFromRemote && (await remoteCommit(root, base.ref))) || base.commit;
  const folder = await freshFolder(main, options);
  planned(folder);
  await add(root, folder, ["--detach", "--lock", "--reason", AHEAD], start, options);
  return { folder, commit: start };
}
/** Turns a worktree made ahead into an ordinary one on a new branch. */
export async function claimAhead(root: string, folder: string, branch: string, commit: string) {
  await git(folder, "symbolic-ref", "HEAD", "refs/heads/" + branch);
  await git(root, "branch", "--no-track", "--", branch, commit);
  await git(root, "worktree", "unlock", "--", folder);
}
/** Deletes a worktree made ahead. One that a thread got since stays. */
export async function dropAhead(root: string, folder: string) {
  const listed = (await records(root)).some(
    (fields) =>
      fields.includes("locked " + AHEAD) &&
      fields.some((field) => field.startsWith("worktree ") && same(field.slice(9), folder)),
  );
  if (!listed) return;
  // Git forgets a worktree even when it could not delete all of its files.
  await rm(folder, { recursive: true, force: true, maxRetries: 3 });
  await git(root, "worktree", "remove", "--force", "--force", "--", folder);
}
/** A worktree on a branch that is there already and open nowhere. */
export async function openBranch(
  root: string,
  branch: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  const common = await repository(root);
  const main = await verified(root, (await checkouts(root))[0].path, common);
  return place(root, await freshFolder(main, options), common, [], branch, options, created);
}
/** A worktree of another repository at a place inside a worktree, on a new branch from `base`. */
export async function addNested(
  root: string,
  folder: string,
  branch: string,
  /** One of its branches. Without one it starts from what is checked out. */
  base?: string,
  options?: WorktreeOptions,
  created?: () => void,
) {
  const common = await repository(root);
  const start =
    (base && options?.worktreeFromRemote && (await remoteCommit(root, base))) ||
    (await git(root, "rev-parse", "--verify", base ? "refs/heads/" + base : "HEAD")).trim();
  // The sparse checkout patterns are those of the project's own repository.
  const own = options && { ...options, sparsePatterns: undefined };
  return place(root, folder, common, ["-b", branch], start, own, created);
}
/** The same on a branch that is there already. */
export const openNested = async (root: string, folder: string, branch: string) =>
  place(root, folder, await repository(root), [], branch);
/** Refuses a folder that is not the root of its checkout. */
export const checkoutRoot = repository;
/** A worktree on a new branch at a commit no branch here has, for work from another machine. */
export async function addWorktree(
  root: string,
  branch: string,
  commit: string,
  options?: WorktreeOptions,
) {
  const common = await repository(root);
  const main = await verified(root, (await checkouts(root))[0].path, common);
  const folder = await freshFolder(main, options);
  await checkoutGit(root, "worktree", "add", "-b", branch, "--", folder, commit);
  return verified(root, folder, common);
}
/** Takes back a worktree that addWorktree just made, with its branch. */
export async function dropWorktree(root: string, folder: string, branch: string) {
  await git(root, "worktree", "remove", "--force", "--", folder);
  await git(root, "branch", "-D", "--", branch);
}
