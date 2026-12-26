import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import type { BranchAction, Branches } from "@w-code/contracts";
import { git } from "./git";

const heads = "refs/heads/";
const remotes = "refs/remotes/";
const tags = "refs/tags/";
const originHead = "refs/remotes/origin/HEAD";
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const files = (text: string) => text.split("\0").filter(Boolean);

/** The default branch of a repository whose origin names none. */
export const mainBranch = (names: string[]) => ["main", "master"].find((name) => names.includes(name));

/** The branches and tags of the repository, the ones with the latest commits first. */
export async function branches(root: string): Promise<Branches> {
  const fields = [
    "refname",
    "HEAD",
    "worktreepath",
    "symref",
    "upstream:short",
    "upstream:track,nobracket",
  ];
  const [rows, moves] = await Promise.all([
    git(root, [
      "for-each-ref",
      "--sort=-creatordate",
      "--format=" + fields.map((field) => `%(${field})`).join("%00"),
      heads,
      remotes,
      tags,
    ]),
    // A repository without commits has no history of HEAD.
    git(root, ["log", "--walk-reflogs", "--format=%gs", "-n", "300", "HEAD", "--"]).catch(() => ""),
  ]);
  const found: Branches = { local: [], remote: [], tags: [], recent: [] };
  for (const row of lines(rows)) {
    const [ref, current, folder, alias, upstream, track] = row.split("\0");
    if (ref.startsWith(heads))
      found.local.push({
        name: ref.slice(heads.length),
        elsewhere: current !== "*" && folder ? normalize(folder) : undefined,
        upstream: upstream && track !== "gone" ? upstream : undefined,
        ahead: Number(/ahead (\d+)/.exec(track)?.[1] ?? 0),
        behind: Number(/behind (\d+)/.exec(track)?.[1] ?? 0),
      });
    else if (ref.startsWith(tags)) found.tags.push(ref.slice(tags.length));
    // origin/HEAD only points at another branch.
    else if (!alias) found.remote.push(ref.slice(remotes.length));
    else if (ref === originHead) found.default = alias.slice((remotes + "origin/").length);
  }
  found.default ??= mainBranch(found.local.map(({ name }) => name));
  const left = lines(moves).flatMap((move) => /^checkout: moving from (\S+) to /.exec(move)?.[1] ?? []);
  found.recent = [...new Set(left)]
    .filter((name) => found.local.some((branch) => branch.name === name))
    .slice(0, 5);
  return found;
}

/** Changes branches or the checkout, and returns the files this removed. Never discards changes. */
export async function branchAction(root: string, action: BranchAction): Promise<string[]> {
  if (!existsSync(join(root, ".git"))) throw Error("Open the repository root to work with branches.");
  const found = await branches(root);
  const local = (name: string) => found.local.some((branch) => branch.name === name);
  function known(ref: unknown) {
    if (typeof ref === "string")
      for (const [prefix, names] of [
        [heads, found.local.map((branch) => branch.name)],
        [remotes, found.remote],
        [tags, found.tags],
      ] as const)
        if (ref.startsWith(prefix) && names.includes(ref.slice(prefix.length)))
          return { ref, prefix, name: ref.slice(prefix.length) };
    throw Error("This branch is gone. Open the menu again.");
  }
  function own(ref: string) {
    const { prefix, name } = known(ref);
    if (prefix !== heads) throw Error("Only local branches can be renamed or deleted.");
    return name;
  }
  async function free(name: unknown) {
    if (typeof name !== "string" || !name || name.startsWith("-")) throw Error("Enter a branch name.");
    const valid = await git(root, ["check-ref-format", "--branch", name]).catch(() => "");
    if (valid.trim() !== name) throw Error("Git does not allow this branch name.");
    if (local(name)) throw Error(name + " already exists.");
    return name;
  }
  const run = (...args: string[]) =>
    git(root, args).catch((error: Error) => {
      throw Error(explain(error.message));
    });
  const change = (...args: string[]) => run("switch", "--quiet", "--no-guess", ...args);

  const before = (await git(root, ["rev-parse", "--verify", "HEAD"]).catch(() => "")).trim();
  switch (action.kind) {
    case "checkout": {
      const { ref, prefix, name } = known(action.ref);
      const short = name.slice(name.indexOf("/") + 1);
      if (prefix === tags) await change("--detach", ref);
      else if (prefix === heads) await change(name);
      else if (local(short)) await change(short);
      else await change("--create", short, "--track", ref);
      break;
    }
    case "revision": {
      const revision = String(action.revision).trim();
      const commit = await git(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        revision + "^{commit}",
      ]).catch(() => "");
      if (!revision || !commit) throw Error("There is no tag or commit with this name.");
      await change("--detach", commit.trim());
      break;
    }
    case "create": {
      const name = await free(action.name);
      await change("--create", name, ...(action.from ? ["--no-track", known(action.from).ref] : []));
      break;
    }
    case "merge":
      await merge(root, known(action.ref).ref);
      break;
    case "update": {
      const upstream = await git(root, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).catch(
        () => "",
      );
      if (!upstream) throw Error("This branch does not track a remote branch yet. Push it first.");
      await merge(root, upstream.trim());
      break;
    }
    case "rename":
      await run("branch", "--move", own(action.ref), await free(action.name));
      return [];
    case "delete":
      await run("branch", action.force ? "-D" : "-d", own(action.ref));
      return [];
    default:
      throw Error("Unknown branch action.");
  }
  return before ? removedSince(root, before) : [];
}

/** The files of a commit that a switch to another one took away. */
export async function removedSince(root: string, before: string) {
  const removed = await git(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=D",
    "-z",
    before,
    "HEAD",
  ]);
  return files(removed).filter((path) => !existsSync(join(root, path)));
}

/** Merges into the checked out branch, or leaves everything as it was. */
async function merge(root: string, ref: string) {
  const unfinished = () =>
    git(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]).then(
      () => true,
      () => false,
    );
  if (await unfinished()) throw Error("Finish the merge in progress first.");
  try {
    await git(root, ["merge", "--quiet", "--no-edit", ref]);
  } catch (error) {
    if (!(await unfinished())) throw Error(explain((error as Error).message));
    const conflicts = files(await git(root, ["diff", "--name-only", "--diff-filter=U", "-z"]));
    await git(root, ["merge", "--abort"]);
    if (!conflicts.length) throw Error(explain((error as Error).message));
    throw Error(
      `Both branches changed ${listed(conflicts)}. Nothing was merged. Merge in a terminal to resolve this.`,
    );
  }
}

function listed(paths: string[]) {
  const more = paths.length > 3 ? ` and ${paths.length - 3} more` : "";
  return paths.slice(0, 3).join(", ") + more;
}

export function explain(reason: string) {
  const blocked = /would be overwritten by (?:checkout|merge):\r?\n((?:[\t ]+\S.*\r?\n?)+)/.exec(reason);
  if (blocked)
    return `Commit or undo your changes first. The other branch has its own version of ${listed(blocked[1].trim().split(/\s*\n\s*/))}.`;
  const used = /already (?:used by worktree|checked out) at '(.+)'/.exec(reason);
  if (used) return "This branch is open in the worktree " + used[1] + ".";
  const unmerged = /branch '(.+)' is not fully merged/.exec(reason);
  if (unmerged) return unmerged[1] + " has commits that are not merged. Deleting it loses them.";
  return reason.replace(/^(?:fatal|error): /, "");
}
