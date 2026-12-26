import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { stopProcess } from "@w-code/agents/process";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Result from "effect/Result";
import { attempt, io, refused, workspaceMethod } from "./effects";
import { gitProgram } from "./gitProgram";
import { looksSecret } from "./secrets";
import * as Worktrees from "./worktrees";

/** What one checkout can send. The gateway takes 32 MB, and the pack goes in as base64. */
const PACK_LIMIT = 20 * 1024 * 1024;
const FILES_LIMIT = 200 * 1024 * 1024;
const tooLarge = () =>
  refused(
    "pack.size",
    "This checkout has more than 20 MB the other machine lacks. Push the branch and pull it there first.",
  );
const isHash = (value: unknown): value is string =>
  typeof value === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

type Options = { input?: string | Uint8Array; index?: string };
const bytes = Effect.fn("CheckoutPack.bytes")(function* (
  root: string,
  args: string[],
  { input, index }: Options = {},
) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const who = { NAME: "W Code", EMAIL: "w-code@localhost", DATE: "@0 +0000" };
  const spawn = attempt("pack.spawn", () =>
    Bun.spawn(
      [
        gitProgram(),
        "--no-optional-locks",
        "-c",
        "core.fsmonitor=false",
        "-c",
        "core.hooksPath=/dev/null",
        "-c",
        "submodule.recurse=false",
        "-c",
        "commit.gpgSign=false",
        ...args,
      ],
      {
        cwd: root,
        env: {
          ...env,
          // The same work gives the same commits, so a repeated move is recognized.
          ...Object.fromEntries(
            Object.entries(who).flatMap(([key, value]) => [
              ["GIT_AUTHOR_" + key, value],
              ["GIT_COMMITTER_" + key, value],
            ]),
          ),
          LC_ALL: "C",
          GIT_TERMINAL_PROMPT: "0",
          GIT_NO_LAZY_FETCH: "1",
          GIT_NO_REPLACE_OBJECTS: "1",
          GIT_ALLOW_PROTOCOL: "",
          GIT_LFS_SKIP_SMUDGE: "1",
          ...(index ? { GIT_INDEX_FILE: index } : {}),
        },
        stdin: input === undefined ? "ignore" : Buffer.from(input),
        stdout: "pipe",
        stderr: "pipe",
        timeout: 120_000,
        maxBuffer: PACK_LIMIT + 1024 * 1024,
      },
    ),
  );
  const [out, err, code] = yield* Effect.acquireUseRelease(
    spawn,
    (child) =>
      Effect.all(
        [
          io("pack.stdout", () => new Response(child.stdout).bytes()),
          io("pack.stderr", () => new Response(child.stderr).text()),
          io("pack.exit", () => child.exited),
        ],
        { concurrency: 3 },
      ),
    (child) =>
      Effect.gen(function* () {
        if (child.exitCode === null && !child.signalCode)
          yield* io("pack.stop", () => stopProcess(child));
        yield* io("pack.exit", () => child.exited);
      }),
  );
  if (out.length > PACK_LIMIT) return yield* tooLarge();
  if (code !== 0) return yield* refused("pack.git", err.trim() || "Git command failed");
  return out;
});
const git = (root: string, args: string[], options?: Options) =>
  Effect.map(bytes(root, args, options), (out) => new TextDecoder().decode(out));
const list = (text: string) => text.split("\0").filter(Boolean);

/** The branch checked out in a folder. Empty for a detached one. */
export const branchOfEffect = Effect.fn("CheckoutPack.branch")(function* (root: string) {
  return (yield* git(root, ["branch", "--show-current"]).pipe(Effect.orElseSucceed(() => ""))).trim();
});
export const branchOf = workspaceMethod(branchOfEffect);

/** The newest commits of a checkout, newest first. Undefined for a folder without Git. */
export const commitsOfEffect = Effect.fn("CheckoutPack.commits")(function* (root: string) {
  const repository = yield* Effect.result(git(root, ["rev-parse", "--git-dir"]));
  if (Result.isFailure(repository)) {
    if (repository.failure.message.includes("not a git repository")) return;
    return yield* repository.failure;
  }
  const trees = yield* Worktrees.Worktrees;
  yield* trees.repository(root);
  const rows = yield* git(root, ["rev-list", "--max-count=5000", "HEAD", "--"]).pipe(
    Effect.catch(() =>
      refused(
        "pack.history",
        "Commit something first, so the other machine can tell which project this is.",
      ),
    ),
  );
  return rows.trim().split("\n");
});
export const commitsOf = workspaceMethod((root: string) =>
  Effect.provide(commitsOfEffect(root), Worktrees.Worktrees.layer),
);

/** The index in `commits` of the first one this repository has, or -1. */
export const newestKnownEffect = Effect.fn("CheckoutPack.newestKnown")(
  function* (root: string, commits: string[]) {
    if (!commits.length || !commits.every(isHash)) return -1;
    const trees = yield* Worktrees.Worktrees;
    yield* trees.repository(root);
    const input = commits.join("\n") + "\n";
    const rows = yield* git(root, ["cat-file", "--batch-check=%(objecttype)"], { input });
    return rows.split("\n").indexOf("commit");
  },
  Effect.orElseSucceed(() => -1),
);
export const newestKnown = workspaceMethod((root: string, commits: string[]) =>
  Effect.provide(newestKnownEffect(root, commits), Worktrees.Worktrees.layer),
);

export type Packed = {
  /** The branch checked out here. Empty for a detached one. */
  branch: string;
  /** A commit of the files as they are, on one of what is staged, on HEAD. */
  work: string;
  pack: Uint8Array;
};

/**
 * Packs what a repository with the commit `have` lacks of this checkout: commits, staged and
 * unstaged changes and new files. The checkout, its index and its branches stay as they are.
 */
export const packCheckoutEffect = Effect.fn("CheckoutPack.pack")(function* (root: string, have: string) {
  if (!isHash(have)) return yield* refused("pack.commit", "Invalid commit");
  return yield* Effect.acquireUseRelease(
    io("pack.temporary", () => mkdtemp(join(tmpdir(), "wcb-pack-"))),
    (temporary) =>
      Effect.gen(function* () {
        const at = { index: join(temporary, "index") };
        const left = new Set<string>();
        const wanted = (paths: string[]) =>
          paths.filter((path) => {
            // A folder here is another repository.
            if (!path.endsWith("/") && !looksSecret(path)) return true;
            left.add(path);
            return false;
          });
        const head = (yield* git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
        const current = yield* branchOfEffect(root);
        const index = yield* git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
        yield* io("pack.copyIndex", () => copyFile(index.replace(/\r?\n$/, ""), at.index)).pipe(
          Effect.uninterruptible,
          Effect.catch(() => git(root, ["read-tree", head], at)),
        );
        if (yield* git(root, ["ls-files", "--unmerged", "-z"], at))
          return yield* refused("pack.conflicts", "Resolve the merge conflicts in this checkout first.");
        // Exits with 1 when files differ, which is no failure here.
        yield* Effect.ignore(git(root, ["update-index", "-q", "--refresh"], at));

        const staged = list(
          yield* git(
            root,
            ["diff-index", "--cached", "--name-only", "--no-renames", "-z", head, "--"],
            at,
          ),
        );
        const secret = staged.filter((path) => !wanted([path]).length);
        if (secret.length)
          yield* git(root, ["--literal-pathspecs", "reset", "-q", head, "--", ...secret], at);
        const stagedTree = (yield* git(root, ["write-tree"], at)).trim();

        const changed = yield* git(
          root,
          ["diff-files", "--name-only", "--no-renames", "--ignore-submodules=all", "-z"],
          at,
        );
        const added = yield* git(root, ["ls-files", "--others", "--exclude-standard", "-z"], at);
        const paths = wanted([...new Set([...list(changed), ...list(added)])]);
        let size = 0;
        for (const path of paths) {
          size += yield* Effect.tryPromise(() => lstat(join(root, path))).pipe(
            Effect.match({ onSuccess: ({ size }) => size, onFailure: () => 0 }),
          );
          if (size > FILES_LIMIT) return yield* tooLarge();
        }
        if (paths.length)
          yield* git(root, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], {
            ...at,
            input: paths.join("\0") + "\0",
          });
        const tree = (yield* git(root, ["write-tree"], at)).trim();
        const commit = (tree: string, parent: string) =>
          Effect.map(git(root, ["commit-tree", tree, "-p", parent, "-m", "W Code move"]), (id) =>
            id.trim(),
          );
        const work = yield* commit(tree, yield* commit(stagedTree, head));
        const pack = yield* bytes(root, ["pack-objects", "--revs", "--thin", "--stdout", "-q"], {
          input: `${work}\n^${have}\n`,
        });
        return { branch: current, work, pack, left: [...left] };
      }),
    (temporary) => io("pack.cleanup", () => rm(temporary, { recursive: true, force: true })),
  );
});
export const packCheckout = workspaceMethod(packCheckoutEffect);

/**
 * Puts a packed checkout in a new worktree on a new branch, staged and unstaged as it was. No
 * branch or checkout that was here changes, and no hook of the repository runs.
 */
export const unpackCheckoutEffect = Effect.fn("CheckoutPack.unpack")(function* (
  root: string,
  { branch, work, pack }: Packed,
  options?: Worktrees.WorktreeOptions,
) {
  if (!isHash(work) || typeof branch !== "string") return yield* refused("pack.move", "Invalid move");
  const trees = yield* Worktrees.Worktrees;
  yield* trees.repository(root);
  // `strict` refuses broken objects, missing ones and paths that lead into .git.
  yield* git(root, ["index-pack", "--stdin", "--fix-thin", "--strict"], { input: pack });
  const [staged, head] = (yield* git(root, ["rev-parse", `${work}~1`, `${work}~2`])).split("\n");
  const name = yield* freeBranch(root, branch, work);
  return yield* Effect.acquireUseRelease(
    trees.addWorktree(root, name, head, options),
    (folder) =>
      Effect.gen(function* () {
        yield* git(folder, ["read-tree", "-m", "-u", head, work]);
        yield* git(folder, ["read-tree", staged]);
        yield* Effect.ignore(git(folder, ["update-index", "-q", "--refresh"]));
        return { root: folder, branch: name };
      }),
    // Both were made here a moment ago, and the other machine still has everything.
    (folder, exit) =>
      Exit.isFailure(exit) ? Effect.ignore(trees.dropWorktree(root, folder, name)) : Effect.void,
  );
});
export const unpackCheckout = workspaceMethod(
  (root: string, packed: Packed, options?: Worktrees.WorktreeOptions) =>
    Effect.provide(unpackCheckoutEffect(root, packed, options), Worktrees.Worktrees.layer),
);

const freeBranch = Effect.fn("CheckoutPack.freeBranch")(function* (
  root: string,
  wanted: string,
  work: string,
) {
  const refs = yield* git(root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"]);
  const taken = refs.toLowerCase().split("\n").filter(Boolean);
  const valid =
    wanted &&
    !wanted.startsWith("-") &&
    (yield* Effect.isSuccess(git(root, ["check-ref-format", "refs/heads/" + wanted])));
  const names = valid
    ? [wanted, wanted + "-moved", ...Array.from({ length: 8 }, (_, i) => `${wanted}-moved-${i + 2}`)]
    : [];
  // Git keeps a branch as a file, so "a" and "a/b" cannot both exist.
  const free = names.find((name) => {
    const mine = name.toLowerCase();
    return !taken.some((it) => it === mine || it.startsWith(mine + "/") || mine.startsWith(it + "/"));
  });
  return free ?? "moved-" + work.slice(0, 12) + "-" + crypto.randomUUID().slice(0, 4);
});
