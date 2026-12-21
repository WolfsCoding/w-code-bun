import { execFile } from "node:child_process";
import { promisify } from "node:util";
import { mkdir, realpath } from "node:fs/promises";
import { basename, dirname, isAbsolute, join, normalize, relative } from "node:path";
import type { Worktree, WorktreeCatalog, WorktreeRequest } from "../protocol";

const execute = promisify(execFile);
const same = (left: string, right: string) => relative(left, right) === "";

async function git(root: string, ...args: string[]) {
  // A launch from another checkout or a Git hook must not redirect this operation.
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
  const { stdout } = await execute(
    "git",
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
      windowsHide: true,
      timeout: args[1] === "add" ? 120000 : 10000,
      maxBuffer: 8 * 1024 * 1024,
      env: {
        ...env,
        LC_ALL: "C",
        GIT_TERMINAL_PROMPT: "0",
        GIT_NO_LAZY_FETCH: "1",
        GIT_ALLOW_PROTOCOL: "",
        GIT_LFS_SKIP_SMUDGE: "1",
      },
    },
  );
  return stdout;
}

async function repository(root: string) {
  const [top, common] = await Promise.all([
    git(root, "rev-parse", "--show-toplevel"),
    git(root, "rev-parse", "--path-format=absolute", "--git-common-dir"),
  ]);
  if (!same(top.replace(/\r?\n$/, ""), root) || !same(await realpath(root), root))
    throw Error("Open the Git repository root to use worktrees.");
  return realpath(common.replace(/\r?\n$/, ""));
}

// As in W Code's project.ts, use NUL records to preserve whitespace and non-ASCII paths.
async function checkouts(root: string) {
  const records = await git(root, "worktree", "list", "--porcelain", "-z");
  return records
    .split("\0\0")
    .filter(Boolean)
    .map((record): Worktree => {
      const fields = record.split("\0");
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

async function catalog(root: string): Promise<WorktreeCatalog> {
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

async function verified(root: string, path: string, common: string) {
  const entry = (await checkouts(root)).find((tree) => tree.path === path && !tree.unavailable);
  if (!entry || !same(await repository(path), common))
    throw Error("Choose an available worktree from this repository.");
  return realpath(path);
}

export async function resolveWorktree(root: string, request: WorktreeRequest) {
  const common = await repository(root);
  if (request?.kind === "open") return verified(root, request.path, common);
  if (request?.kind !== "create") throw Error("Invalid worktree request.");
  const { branch, ref, commit } = request;
  if (typeof branch !== "string" || !branch || /^(-|@\{)/.test(branch) || branch.includes("\0"))
    throw Error("Enter a valid branch name.");
  const { trees, bases } = await catalog(root);
  if (!bases.some((base) => base.ref === ref && base.commit === commit))
    throw Error("Base branch changed or unavailable. Refresh worktrees and choose it again.");
  if (bases.some((base) => base.ref === branch)) throw Error("That branch already exists.");
  await git(root, "check-ref-format", "--branch", branch).catch(() => {
    throw Error("Enter a valid Git branch name.");
  });
  // Derive the location from the verified main checkout, never from a renderer path or branch.
  const main = await verified(root, trees[0].path, common);
  const parent = join(dirname(main), basename(main) + ".wc-worktrees");
  await mkdir(parent, { recursive: true });
  if (!same(await realpath(parent), parent)) throw Error("Worktree directory must not be a link.");
  const folder = join(parent, crypto.randomUUID().slice(0, 12));
  // Pin to the displayed commit. Never reset a branch or remove partial work on failure.
  await git(root, "worktree", "add", "-b", branch, "--", folder, commit);
  return verified(root, folder, common);
}
