import { copyFile, lstat, mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { gitProgram } from "./gitProgram";
import { looksSecret } from "./secrets";
import { addWorktree, checkoutRoot, dropWorktree, type WorktreeOptions } from "./worktrees";

/** What one checkout can send. The gateway takes 32 MB, and the pack goes in as base64. */
const PACK_LIMIT = 20 * 1024 * 1024;
const FILES_LIMIT = 200 * 1024 * 1024;
const tooLarge = () =>
  Error(
    "This checkout has more than 20 MB the other machine lacks. Push the branch and pull it there first.",
  );
const isHash = (value: unknown): value is string =>
  typeof value === "string" && /^([0-9a-f]{40}|[0-9a-f]{64})$/.test(value);

type Options = { input?: string | Uint8Array; index?: string };
async function bytes(root: string, args: string[], { input, index }: Options = {}) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const who = { NAME: "W Code", EMAIL: "w-code@localhost", DATE: "@0 +0000" };
  const child = Bun.spawn(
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
  );
  const [out, err, code] = await Promise.all([
    new Response(child.stdout).bytes(),
    new Response(child.stderr).text(),
    child.exited,
  ]);
  if (out.length > PACK_LIMIT) throw tooLarge();
  if (code !== 0) throw Error(err.trim() || "Git command failed");
  return out;
}
const git = async (root: string, args: string[], options?: Options) =>
  new TextDecoder().decode(await bytes(root, args, options));
const list = (text: string) => text.split("\0").filter(Boolean);

/** The branch checked out in a folder. Empty for a detached one. */
export const branchOf = (root: string) =>
  git(root, ["symbolic-ref", "--short", "-q", "HEAD"]).then(
    (name) => name.trim(),
    () => "",
  );

/** The newest commits of a checkout, newest first. Undefined for a folder without Git. */
export async function commitsOf(root: string) {
  try {
    await git(root, ["rev-parse", "--git-dir"]);
  } catch (error) {
    if (String(error).includes("not a git repository")) return;
    throw error;
  }
  await checkoutRoot(root);
  const commits = await git(root, ["rev-list", "--max-count=5000", "HEAD", "--"]).catch(() => {
    throw Error("Commit something first, so the other machine can tell which project this is.");
  });
  return commits.trim().split("\n");
}

/** The index in `commits` of the first one this repository has, or -1. */
export async function newestKnown(root: string, commits: string[]) {
  if (!commits.length || !commits.every(isHash)) return -1;
  try {
    await checkoutRoot(root);
    const input = commits.join("\n") + "\n";
    const rows = await git(root, ["cat-file", "--batch-check=%(objecttype)"], { input });
    return rows.split("\n").indexOf("commit");
  } catch {
    return -1;
  }
}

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
export async function packCheckout(root: string, have: string): Promise<Packed & { left: string[] }> {
  if (!isHash(have)) throw Error("Invalid commit");
  const temporary = await mkdtemp(join(tmpdir(), "wcb-pack-"));
  const at = { index: join(temporary, "index") };
  const left = new Set<string>();
  const wanted = (paths: string[]) =>
    paths.filter((path) => {
      // A folder here is another repository.
      if (!path.endsWith("/") && !looksSecret(path)) return true;
      left.add(path);
      return false;
    });
  try {
    const head = (await git(root, ["rev-parse", "--verify", "HEAD^{commit}"])).trim();
    const branch = await branchOf(root);
    const index = await git(root, ["rev-parse", "--path-format=absolute", "--git-path", "index"]);
    await copyFile(index.replace(/\r?\n$/, ""), at.index).catch(() =>
      git(root, ["read-tree", head], at),
    );
    if (await git(root, ["ls-files", "--unmerged", "-z"], at))
      throw Error("Resolve the merge conflicts in this checkout first.");
    // Exits with 1 when files differ, which is no failure here.
    await git(root, ["update-index", "-q", "--refresh"], at).catch(() => {});

    const staged = list(
      await git(root, ["diff-index", "--cached", "--name-only", "--no-renames", "-z", head, "--"], at),
    );
    const secret = staged.filter((path) => !wanted([path]).length);
    if (secret.length)
      await git(root, ["--literal-pathspecs", "reset", "-q", head, "--", ...secret], at);
    const stagedTree = (await git(root, ["write-tree"], at)).trim();

    const changed = await git(
      root,
      ["diff-files", "--name-only", "--no-renames", "--ignore-submodules=all", "-z"],
      at,
    );
    const added = await git(root, ["ls-files", "--others", "--exclude-standard", "-z"], at);
    const paths = wanted([...new Set([...list(changed), ...list(added)])]);
    let size = 0;
    for (const path of paths) {
      size += (await lstat(join(root, path)).catch(() => undefined))?.size ?? 0;
      if (size > FILES_LIMIT) throw tooLarge();
    }
    if (paths.length)
      await git(root, ["update-index", "--add", "--remove", "--replace", "-z", "--stdin"], {
        ...at,
        input: paths.join("\0") + "\0",
      });
    const tree = (await git(root, ["write-tree"], at)).trim();
    const commit = async (tree: string, parent: string) =>
      (await git(root, ["commit-tree", tree, "-p", parent, "-m", "W Code move"])).trim();
    const work = await commit(tree, await commit(stagedTree, head));
    const pack = await bytes(root, ["pack-objects", "--revs", "--thin", "--stdout", "-q"], {
      input: `${work}\n^${have}\n`,
    });
    return { branch, work, pack, left: [...left] };
  } finally {
    await rm(temporary, { recursive: true, force: true });
  }
}

/**
 * Puts a packed checkout in a new worktree on a new branch, staged and unstaged as it was. No
 * branch or checkout that was here changes, and no hook of the repository runs.
 */
export async function unpackCheckout(
  root: string,
  { branch, work, pack }: Packed,
  options?: WorktreeOptions,
) {
  if (!isHash(work) || typeof branch !== "string") throw Error("Invalid move");
  await checkoutRoot(root);
  // `strict` refuses broken objects, missing ones and paths that lead into .git.
  await git(root, ["index-pack", "--stdin", "--fix-thin", "--strict"], { input: pack });
  const [staged, head] = (await git(root, ["rev-parse", `${work}~1`, `${work}~2`])).split("\n");
  const name = await freeBranch(root, branch, work);
  const folder = await addWorktree(root, name, head, options);
  try {
    await git(folder, ["read-tree", "-m", "-u", head, work]);
    await git(folder, ["read-tree", staged]);
    await git(folder, ["update-index", "-q", "--refresh"]).catch(() => {});
    return { root: folder, branch: name };
  } catch (error) {
    // Both were made here a moment ago, and the other machine still has everything.
    await dropWorktree(root, folder, name).catch(() => {});
    throw error;
  }
}

async function freeBranch(root: string, wanted: string, work: string) {
  const refs = await git(root, ["for-each-ref", "--format=%(refname:lstrip=2)", "refs/heads/"]);
  const taken = refs.toLowerCase().split("\n").filter(Boolean);
  const valid =
    wanted &&
    !wanted.startsWith("-") &&
    (await git(root, ["check-ref-format", "refs/heads/" + wanted]).then(
      () => true,
      () => false,
    ));
  const names = valid
    ? [wanted, wanted + "-moved", ...Array.from({ length: 8 }, (_, i) => `${wanted}-moved-${i + 2}`)]
    : [];
  // Git keeps a branch as a file, so "a" and "a/b" cannot both exist.
  const free = names.find((name) => {
    const mine = name.toLowerCase();
    return !taken.some((it) => it === mine || it.startsWith(mine + "/") || mine.startsWith(it + "/"));
  });
  return free ?? "moved-" + work.slice(0, 12) + "-" + crypto.randomUUID().slice(0, 4);
}
