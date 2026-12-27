import { Context, Effect, Layer } from "effect";
import { attempt, io, refused, workspaceMethod } from "./effects";
import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { Worktree, WorktreeCatalog, WorktreeRequest } from "@w-code/contracts";
import type { WorktreeStart } from "@w-code/contracts/worktree";
import type { Preferences } from "@w-code/preferences";
import { cloneCheckout } from "./checkoutCache";
import { mainBranch } from "./branches";
import { gitProgram } from "./gitProgram";

const execute = promisify(execFile);
export const same = (left: string, right: string) => relative(left, right) === "";

const local = (root: string, ...args: string[]) => run(root, args);
export const git = workspaceMethod(local);
// Only a fetch the user turned on or asked for may reach a remote. "file" stays out of submodule clones.
const network = (root: string, protocols: string, ...args: string[]) => run(root, args, protocols);
const remote = (root: string, ...args: string[]) => network(root, remotes + ":file", ...args);
export const remoteGit = workspaceMethod(remote);
const remotes = "http:https:ssh:git";

function run(root: string, args: string[], protocols = "", input?: string) {
  const [command, part] = args[0] === "-c" ? args.slice(2) : args;
  const readOnly =
    ["status", "config", "rev-parse", "for-each-ref", "ls-remote", "check-ref-format"].includes(
      command,
    ) ||
    (command === "worktree" && part === "list");
  const work = io("worktree.git", async (signal) => {
    // A launch from another checkout or a Git hook must not redirect this operation.
    const env = { ...process.env };
    for (const key of Object.keys(env)) {
      if (/^GIT_/i.test(key) && !(protocols && /^GIT_SSH/i.test(key))) delete env[key];
    }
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
        signal: readOnly ? signal : undefined,
        timeout:
          protocols || part === "add" || ["status", "switch", "merge", "checkout"].includes(command)
            ? 120000
            : 10000,
        maxBuffer: 8 * 1024 * 1024,
        env: {
          ...env,
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
          ...(command === "fetch" && { GCM_INTERACTIVE: "never" }),
          GIT_NO_LAZY_FETCH: "1",
          GIT_ALLOW_PROTOCOL: protocols,
          GIT_LFS_SKIP_SMUDGE: "1",
        },
      },
    );
    if (input !== undefined) work.child.stdin?.end(input);
    return (await work).stdout;
  });
  return readOnly ? work : Effect.uninterruptible(work);
}

/** Writes a checkout with one process per core, unless the user told Git how many to use. */
const checkout = Effect.fn("Worktrees.checkout")(function* (root: string, ...args: string[]) {
  const chosen = yield* local(root, "config", "--get", "checkout.workers").pipe(
    Effect.orElseSucceed(() => ""),
  );
  return yield* local(root, ...(chosen ? [] : ["-c", "checkout.workers=0"]), ...args);
});
export const checkoutGit = workspaceMethod(checkout);
const canonical = (path: string) => io("worktree.realpath", () => realpath(path));
const repositoryEffect = Effect.fn("Worktrees.repository")(function* (root: string) {
  const [top, common] = yield* Effect.all(
    [
      local(root, "rev-parse", "--show-toplevel"),
      local(root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
    ],
    { concurrency: 2 },
  );
  if (!same(top.replace(/\r?\n$/, ""), root) || !same(yield* canonical(root), root))
    return yield* refused("worktree.root", "Open the Git repository root to use worktrees.");
  return yield* canonical(common.replace(/\r?\n$/, ""));
});
export const repository = workspaceMethod(repositoryEffect);

/** Locks a worktree that was made before its thread is sent. Nothing lists it while it says this. */
const AHEAD = "W Code made this for a thread that is not sent yet";

// As in W Code's project.ts, use NUL records to preserve whitespace and non-ASCII paths.
const records = (root: string) =>
  local(root, "worktree", "list", "--porcelain", "-z").pipe(
    Effect.map((raw) =>
      raw
        .split("\0\0")
        .filter(Boolean)
        .map((record) => record.split("\0")),
    ),
  );

const checkoutsEffect = Effect.fn("Worktrees.checkouts")(function* (root: string) {
  return (yield* records(root))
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
});
export const checkouts = workspaceMethod(checkoutsEffect);

/** Every folder this repository is checked out in. */
export const worktreePaths = async (root: string) =>
  (await checkouts(root)).filter((tree) => !tree.unavailable).map((tree) => tree.path);

export const worktreeBranches = async (root: string) =>
  Object.fromEntries((await checkouts(root)).map((tree) => [tree.path, tree.branch]));

const worktreesEffect = Effect.fn("Worktrees.list")(function* (root: string) {
  const common = yield* repositoryEffect(root);
  const result = yield* catalogEffect(root);
  yield* Effect.forEach(
    result.trees.filter((tree) => !tree.unavailable),
    (tree) =>
      Effect.gen(function* () {
        if (!tree.current && !same(yield* repositoryEffect(tree.path), common)) {
          tree.unavailable = true;
          return;
        }
        tree.status = tree.locked
          ? "Locked"
          : (yield* local(tree.path, "status", "--porcelain", "-z", "--untracked-files=normal"))
            ? "Modified"
            : "Clean";
      }).pipe(
        Effect.catch(() =>
          Effect.sync(() => {
            tree.unavailable = true;
          }),
        ),
      ),
    { concurrency: 4, discard: true },
  );
  return result;
});
export const worktrees = workspaceMethod(worktreesEffect);

const catalogEffect = Effect.fn("Worktrees.catalog")(function* (root: string) {
  const [trees, refs] = yield* Effect.all(
    [
      checkoutsEffect(root),
      local(root, "for-each-ref", "--format=%(refname)%00%(objectname)", "refs/heads/"),
    ],
    { concurrency: 2 },
  );
  const bases = refs
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => {
      const [ref, commit] = row.split("\0");
      return { ref: ref.slice("refs/heads/".length), commit };
    });
  return { trees, bases } satisfies WorktreeCatalog;
});
export const catalog = workspaceMethod(catalogEffect);

/** Unlike `worktrees`, this does not look into every checkout. */
const startEffect = Effect.fn("Worktrees.start")(function* (root: string) {
  if (!existsSync(join(root, ".git"))) return null;
  yield* repositoryEffect(root);
  const [{ trees, bases }, { remotes, head }] = yield* Effect.all(
    [catalogEffect(root), remoteBases(root)],
    { concurrency: 2 },
  );
  if (!bases.length) return null;
  const known = (name?: string) => bases.find(({ ref }) => ref === name)?.ref;
  const current = trees.find((tree) => tree.current)?.branch;
  return {
    bases,
    remotes,
    base: known(head) ?? mainBranch(bases.map(({ ref }) => ref)) ?? known(current) ?? bases[0].ref,
    trees: trees.filter((tree) => !tree.unavailable).map(({ path, branch }) => ({ path, branch })),
  } satisfies WorktreeStart;
});
export const worktreeStart = workspaceMethod(startEffect);

/** The branches of the remotes as last fetched, and the default one of origin. */
const remoteBases = Effect.fn("Worktrees.remoteBases")(function* (root: string) {
  const fields = "%(refname:lstrip=2)%00%(objectname)%00%(symref:lstrip=3)";
  const rows = (yield* local(root, "for-each-ref", "--format=" + fields, "refs/remotes/"))
    .split(/\r?\n/)
    .filter(Boolean)
    .map((row) => row.split("\0"));
  return {
    remotes: rows.filter(([, , alias]) => !alias).map(([ref, commit]) => ({ ref, commit })),
    head: rows.find(([ref, , alias]) => alias && ref === "origin/HEAD")?.[2],
  };
});

const verified = Effect.fn("Worktrees.verified")(function* (root: string, path: string, common: string) {
  const entry = (yield* checkoutsEffect(root)).find((tree) => tree.path === path && !tree.unavailable);
  if (!entry || !same(yield* repositoryEffect(path), common))
    return yield* refused("worktree.verify", "Choose an available worktree from this repository.");
  return yield* canonical(path);
});

export const fetchRemote = workspaceMethod((root: string) =>
  remote(root, "fetch", "--quiet", "--no-recurse-submodules").pipe(
    Effect.asVoid,
    Effect.catch(({ cause }) => {
      // Git can repeat the remote's address, which may hold a password.
      const reason = String((cause as { stderr?: string }).stderr ?? "").replace(/\/\/[^/@\s]*@/g, "//");
      return refused("worktree.fetch", "Fetch failed. " + (reason.trim() || "Check your connection."));
    }),
  ),
);

/** Only advance a clean checkout tracking origin's default branch. Never rebase or stash. */
export async function fastForwardDefault(root: string, busy: () => boolean) {
  const ref = (
    await git(root, "symbolic-ref", "--quiet", "refs/remotes/origin/HEAD").catch(() => "")
  ).trim();
  if (!ref.startsWith("refs/remotes/origin/") || busy()) return false;
  const branch = ref.slice("refs/remotes/origin/".length);
  const target = (await git(root, "rev-parse", "--verify", ref + "^{commit}")).trim();
  const head = (await git(root, "rev-parse", "--verify", "HEAD")).trim();
  if (head === target || !/^[a-f0-9]{40,64}$/.test(target)) return false;
  const behind = await git(root, "merge-base", "--is-ancestor", head, target).then(
    () => true,
    () => false,
  );
  if (!behind) return false;
  const clean = (
    await git(
      root,
      "status",
      "--porcelain=v2",
      "--branch",
      "--untracked-files=normal",
      "--ignore-submodules=none",
    )
  )
    .trimEnd()
    .split(/\r?\n/);
  if (
    busy() ||
    clean.some((line) => !line.startsWith("# ")) ||
    !clean.includes("# branch.head " + branch) ||
    !clean.includes("# branch.oid " + head) ||
    !clean.includes("# branch.upstream origin/" + branch)
  )
    return false;
  await git(
    root,
    "-c",
    "merge.autoStash=false",
    "merge",
    "--ff-only",
    "--no-edit",
    "--no-autostash",
    target,
  );
  return true;
}

// Identify the commit without a shared FETCH_HEAD, which a second fetch can replace.
const fetchCommit = Effect.fn("Worktrees.fetchCommit")(function* (
  root: string,
  name: string,
  ref: string,
) {
  const rows = yield* remote(root, "ls-remote", "--", name, ref);
  const commit = rows
    .split(/\r?\n/)
    .find((row) => row.endsWith("\t" + ref))
    ?.split("\t")[0];
  if (!commit) return;
  yield* remote(
    root,
    "fetch",
    "--quiet",
    "--no-recurse-submodules",
    "--no-write-fetch-head",
    "--",
    name,
    ref,
  );
  return (yield* local(root, "rev-parse", "--verify", commit + "^{commit}")).trim();
});

// The tracked branch, else the same name on origin. Undefined when the remote has neither.
const remoteCommit = Effect.fn("Worktrees.remoteCommit")(function* (root: string, branch: string) {
  const fields = "%(upstream:remotename)%00%(upstream:remoteref)";
  const [refs, names] = yield* Effect.all(
    [local(root, "for-each-ref", "--format=" + fields, "refs/heads/" + branch), local(root, "remote")],
    { concurrency: 2 },
  );
  const known = names.split(/\r?\n/).filter(Boolean);
  const [tracked, trackedRef] = refs.replace(/\r?\n$/, "").split("\0");
  // Without a local branch of this name it is one of a remote, such as "origin/main".
  const holder = refs ? undefined : known.find((name) => branch.startsWith(name + "/"));
  const remote = holder ?? (tracked || "origin");
  const ref = trackedRef || "refs/heads/" + (holder ? branch.slice(holder.length + 1) : branch);
  if (remote !== "." && !known.includes(remote)) return;
  return yield* fetchCommit(root, remote, ref).pipe(
    Effect.catch(() =>
      refused(
        "worktree.fetch",
        `Could not fetch ${branch} from ${remote}. Check your connection, or turn off Start from remote.`,
      ),
    ),
  );
});

const worktreeParent = Effect.fn("Worktrees.parent")(function* (main: string, folder: string) {
  const ensure = (path: string) => io("worktree.mkdir", () => mkdir(path, { recursive: true }));
  let parent = join(dirname(main), basename(main) + ".wc-worktrees");
  if (folder) {
    const expanded = folder.replace(/^~(?=$|[\\/])/, () => homedir());
    if (!isAbsolute(expanded))
      return yield* refused(
        "worktree.folder",
        "Set Worktree location to a full path, such as D:\\worktrees or ~/worktrees.",
      );
    yield* ensure(expanded);
    // The chosen folder may be a link. The one created inside it may not.
    parent = join(yield* canonical(expanded), basename(main));
  }
  yield* ensure(parent);
  if (!same(yield* canonical(parent), parent))
    return yield* refused("worktree.folder", "Worktree directory must not be a link.");
  return parent;
});

export type WorktreeOptions = Pick<
  Preferences,
  "worktreeFolder" | "worktreeFromRemote" | "worktreeSubmodules"
> & {
  /** Which files a new worktree gets, in the syntax of .gitignore. */
  sparsePatterns?: string;
  checkoutCache?: string;
};
const resolveWorktreeEffect = Effect.fn("Worktrees.resolveWorktree")(function* (
  root: string,
  request: WorktreeRequest,
  options?: WorktreeOptions,
  /** Told about a new worktree as soon as it exists, even if its submodules fail later. */
  created?: (root: string, commit: string) => void,
  /** Puts the branch in a worktree that was made ahead at this commit, if there is one. */
  ahead?: (commit: string) => Promise<string | undefined>,
) {
  const common = yield* repositoryEffect(root);
  if (request?.kind === "open") return yield* verified(root, request.path, common);
  if (request?.kind !== "create") return yield* refused("worktree.request", "Invalid worktree request.");
  const { branch, ref, commit } = request;
  if (typeof branch !== "string" || !branch || /^(-|@\{)/.test(branch) || branch.includes("\0"))
    return yield* refused("worktree.request", "Enter a valid branch name.");
  const { trees, bases } = yield* catalogEffect(root);
  const from = [...bases, ...(yield* remoteBases(root)).remotes].find((base) => base.ref === ref);
  if (!from || from.commit !== commit)
    return yield* refused(
      "worktree.request",
      "Base branch changed or unavailable. Refresh worktrees and choose it again.",
    );
  if (bases.some((base) => base.ref === branch))
    return yield* refused("worktree.request", "That branch already exists.");
  yield* local(root, "check-ref-format", "--branch", branch).pipe(
    Effect.catch(() => refused("worktree.branch", "Enter a valid Git branch name.")),
  );
  // Derive the location from the verified main checkout and the saved setting, never from
  // the request or branch.
  const main = yield* verified(root, trees[0].path, common);
  const start = (options?.worktreeFromRemote && (yield* remoteCommit(root, ref))) || commit;
  const early =
    ahead &&
    (yield* Effect.uninterruptible(
      Effect.gen(function* () {
        const path = yield* io("worktree.take", () => ahead(start));
        if (!path) return;
        yield* attempt("worktree.created", () => created?.(path, start)).pipe(
          Effect.onError(() =>
            trees.some((tree) => same(tree.path, path))
              ? Effect.void
              : releaseUnregistered(root, path, branch, start),
          ),
        );
        return path;
      }),
    ));
  if (early) return yield* verified(root, early, common);
  // Pin to a commit. Never reset a branch or remove partial work on failure.
  const folder = yield* freshFolder(main, options);
  return yield* place(root, folder, common, ["-b", branch], start, options, (folder) =>
    created?.(folder, start),
  );
});
export const resolveWorktree = workspaceMethod(resolveWorktreeEffect);
const freshFolder = (main: string, options?: WorktreeOptions) =>
  Effect.map(worktreeParent(main, options?.worktreeFolder ?? ""), (parent) =>
    join(parent, crypto.randomUUID().slice(0, 12)),
  );

const place = Effect.fn("Worktrees.place")(function* (
  root: string,
  folder: string,
  common: string,
  flags: string[],
  start: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  yield* add(root, folder, flags, start, options, created);
  return yield* verified(root, folder, common);
});
// Only publication transfers ownership. Never force-remove changed files or delete a
// branch that advanced while the registration callback was running.
const releaseUnregistered = Effect.fn("Worktrees.releaseUnregistered")(
  function* (root: string, folder: string, branch: string, createdAt?: string) {
    const tree = (yield* checkoutsEffect(root)).find((tree) => same(tree.path, folder));
    if (!tree || tree.current || tree.locked || tree.unavailable || tree.branch !== branch) return;
    if (createdAt && tree.head !== createdAt) return;
    yield* local(root, "worktree", "remove", "--", folder);
    if (createdAt) yield* local(root, "update-ref", "-d", "refs/heads/" + branch, createdAt);
  },
  (work) => Effect.ignore(work),
);

const add = Effect.fn("Worktrees.add")(function* (
  root: string,
  folder: string,
  flags: string[],
  start: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  const sparse = options?.sparsePatterns;
  const cache = process.platform === "darwin" && sparse === undefined ? options?.checkoutCache : undefined;
  if (sparse !== undefined || cache) flags = [...flags, "--no-checkout"];
  // Do not lose ownership between Git publishing a checkout and recording it.
  yield* Effect.uninterruptible(
    Effect.gen(function* () {
      yield* checkout(root, "worktree", "add", ...flags, "--", folder, start);
      if (cache) {
        yield* io("worktree.clone", () => cloneCheckout(cache, root, folder, git)).pipe(
          Effect.catch(() => checkout(folder, "reset", "--hard", "HEAD")),
        );
      }
      if (created) {
        const branch = flags[0] === "-b" ? flags[1] : undefined;
        yield* canonical(folder).pipe(
          Effect.flatMap((path) => attempt("worktree.created", () => created(path))),
          Effect.onError(() =>
            releaseUnregistered(root, folder, branch ?? start, branch ? start : undefined),
          ),
        );
      }
    }),
  );
  if (sparse !== undefined)
    yield* Effect.andThen(
      run(folder, ["sparse-checkout", "set", "--no-cone", "--stdin"], "", sparse),
      checkout(folder, "checkout", "--quiet"),
    ).pipe(
      Effect.catch(() =>
        refused(
          "worktree.sparse",
          "The worktree was created, but its files could not be checked out with the sparse checkout patterns of the project.",
        ),
      ),
    );
  const submodules = options?.worktreeSubmodules ?? "none";
  if (submodules !== "none" && existsSync(join(folder, ".gitmodules"))) {
    const depth = submodules === "recursive" ? ["--recursive"] : [];
    yield* network(folder, remotes, "submodule", "update", "--init", ...depth).pipe(
      Effect.catch(() =>
        refused(
          "worktree.submodules",
          "The worktree was created, but its submodules could not be downloaded. Refresh to open it.",
        ),
      ),
    );
  }
});
/** Of a local branch, or of a remote one such as "origin/main". */
const branchCommitEffect = Effect.fn("Worktrees.branchCommit")(function* (root: string, branch: string) {
  const commit = (place: string) =>
    local(root, "rev-parse", "--verify", `refs/${place}/${branch}^{commit}`);
  return (yield* commit("heads").pipe(Effect.catch(() => commit("remotes")))).trim();
});
export const branchCommit = workspaceMethod(branchCommitEffect);
/** Makes a worktree without a branch while the message that will use it is written. */
const makeAheadEffect = Effect.fn("Worktrees.makeAhead")(function* (
  root: string,
  base: { ref: string; commit: string },
  options: WorktreeOptions,
  /** Told about the folder before it is there, so that it can be removed after a crash. */
  planned: (folder: string) => void,
) {
  const common = yield* repositoryEffect(root);
  const main = yield* verified(root, (yield* checkoutsEffect(root))[0].path, common);
  const start = (options.worktreeFromRemote && (yield* remoteCommit(root, base.ref))) || base.commit;
  const folder = yield* freshFolder(main, options);
  yield* attempt("worktree.planned", () => planned(folder));
  yield* add(root, folder, ["--detach", "--lock", "--reason", AHEAD], start, options);
  return { folder, commit: start };
});
export const makeAhead = workspaceMethod(makeAheadEffect);
/** Turns a worktree made ahead into an ordinary one on a new branch. */
const claimAheadEffect = Effect.fn("Worktrees.claimAhead")(function* (
  root: string,
  folder: string,
  branch: string,
  commit: string,
) {
  yield* local(folder, "symbolic-ref", "HEAD", "refs/heads/" + branch);
  yield* local(root, "branch", "--no-track", "--", branch, commit);
  yield* local(root, "worktree", "unlock", "--", folder);
}, Effect.uninterruptible);
export const claimAhead = workspaceMethod(claimAheadEffect);
/** Deletes a worktree made ahead. One that a thread got since stays. */
const dropAheadEffect = Effect.fn("Worktrees.dropAhead")(function* (root: string, folder: string) {
  const listed = (yield* records(root)).some(
    (fields) =>
      fields.includes("locked " + AHEAD) &&
      fields.some((field) => field.startsWith("worktree ") && same(field.slice(9), folder)),
  );
  if (!listed) return;
  // Git forgets a worktree even when it could not delete all of its files.
  yield* io("worktree.drop", () => rm(folder, { recursive: true, force: true, maxRetries: 3 }));
  yield* local(root, "worktree", "remove", "--force", "--force", "--", folder);
}, Effect.uninterruptible);
export const dropAhead = workspaceMethod(dropAheadEffect);
/** A worktree on a branch that is there already and open nowhere. */
const openBranchEffect = Effect.fn("Worktrees.openBranch")(function* (
  root: string,
  branch: string,
  options?: WorktreeOptions,
  created?: (root: string) => void,
) {
  const common = yield* repositoryEffect(root);
  const main = yield* verified(root, (yield* checkoutsEffect(root))[0].path, common);
  return yield* place(root, yield* freshFolder(main, options), common, [], branch, options, created);
});
export const openBranch = workspaceMethod(openBranchEffect);
/** A worktree of another repository at a place inside a worktree, on a new branch from `base`. */
const addNestedEffect = Effect.fn("Worktrees.addNested")(function* (
  root: string,
  folder: string,
  branch: string,
  /** One of its branches. Without one it starts from what is checked out. */
  base?: string,
  options?: WorktreeOptions,
  created?: () => void,
) {
  const common = yield* repositoryEffect(root);
  const start =
    (base && options?.worktreeFromRemote && (yield* remoteCommit(root, base))) ||
    (yield* local(root, "rev-parse", "--verify", base ? "refs/heads/" + base : "HEAD")).trim();
  // The sparse checkout patterns are those of the project's own repository.
  const own = options && { ...options, sparsePatterns: undefined };
  return yield* place(root, folder, common, ["-b", branch], start, own, created);
});
export const addNested = workspaceMethod(addNestedEffect);
/** The same on a branch that is there already. */
const openNestedEffect = Effect.fn("Worktrees.openNested")(function* (
  root: string,
  folder: string,
  branch: string,
) {
  return yield* place(root, folder, yield* repositoryEffect(root), [], branch);
});
export const openNested = workspaceMethod(openNestedEffect);
/** Refuses a folder that is not the root of its checkout. */
export const checkoutRoot = repository;
/** A worktree on a new branch at a commit no branch here has, for work from another machine. */
const addWorktreeEffect = Effect.fn("Worktrees.addWorktree")(function* (
  root: string,
  branch: string,
  commit: string,
  options?: WorktreeOptions,
) {
  const common = yield* repositoryEffect(root);
  const main = yield* verified(root, (yield* checkoutsEffect(root))[0].path, common);
  const folder = yield* freshFolder(main, options);
  yield* checkout(root, "worktree", "add", "-b", branch, "--", folder, commit);
  return yield* verified(root, folder, common);
});
export const addWorktree = workspaceMethod(addWorktreeEffect);
/** Takes back a worktree that addWorktree just made, with its branch. */
const dropWorktreeEffect = Effect.fn("Worktrees.dropWorktree")(function* (
  root: string,
  folder: string,
  branch: string,
) {
  yield* local(root, "worktree", "remove", "--force", "--", folder);
  yield* local(root, "branch", "-D", "--", branch);
}, Effect.uninterruptible);
export const dropWorktree = workspaceMethod(dropWorktreeEffect);

const operations = {
  fetchCommit,
  git: local,
  remoteGit: remote,
  checkout,
  repository: repositoryEffect,
  checkouts: checkoutsEffect,
  list: worktreesEffect,
  catalog: catalogEffect,
  start: startEffect,
  resolveWorktree: resolveWorktreeEffect,
  branchCommit: branchCommitEffect,
  makeAhead: makeAheadEffect,
  claimAhead: claimAheadEffect,
  dropAhead: dropAheadEffect,
  openBranch: openBranchEffect,
  addNested: addNestedEffect,
  openNested: openNestedEffect,
  addWorktree: addWorktreeEffect,
  dropWorktree: dropWorktreeEffect,
};

export class Worktrees extends Context.Service<Worktrees, typeof operations>()("w-code/Worktrees") {
  static layer = Layer.succeed(Worktrees, operations);
  static live = operations;
}
