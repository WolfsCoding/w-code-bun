import { existsSync } from "node:fs";
import { join, normalize } from "node:path";
import type { BranchAction, Branches } from "@w-code/contracts";
import { Effect, Result } from "effect";
import { command, gitMethod, mutate } from "./git";
import { attempt, refused } from "./effects";

const heads = "refs/heads/";
const remotes = "refs/remotes/";
const tags = "refs/tags/";
const originHead = "refs/remotes/origin/HEAD";
const lines = (text: string) => text.split(/\r?\n/).filter(Boolean);
const files = (text: string) => text.split("\0").filter(Boolean);

/** The default branch of a repository whose origin names none. */
export const mainBranch = (names: string[]) => ["main", "master"].find((name) => names.includes(name));

/** T3 Code's review base selection. Resolve local refs only, including the remote's cached HEAD.
 * The tip is part of the diff cache key because a fetch need not change the checkout. */
export const reviewBaseEffect = Effect.fn("Git.reviewBase")(function* (root: string, branch: string) {
  if (!branch || branch === "(detached)") return;
  const [refs, config] = yield* Effect.all(
    [
      command(root, ["for-each-ref", "--format=%(refname)%00%(objectname)%00%(symref)", heads, remotes]),
      command(root, [
        "config",
        "--null",
        "--get-regexp",
        "^branch\\..*\\.(t3-merge-base-ref|t3-merge-base|gh-merge-base)$",
      ]).pipe(Effect.orElseSucceed(() => "")),
    ],
    { concurrency: 2 },
  );
  const tips = new Map<string, string>();
  const defaults = new Map<string, string>();
  const sources = new Set<string>();
  for (const row of lines(refs)) {
    const [ref, hash, alias] = row.split("\0");
    tips.set(ref, hash);
    if (!ref.startsWith(remotes)) continue;
    const remote = ref.slice(remotes.length).split("/")[0];
    sources.add(remote);
    if (alias && ref.endsWith("/HEAD")) defaults.set(remote, alias);
  }
  const resolve = (ref: string) => {
    const tip = tips.get(ref);
    if (!tip || ref === heads + branch) return;
    const short = ref.replace(/^refs\/(heads|remotes)\//, "");
    const ambiguous = ref.startsWith(remotes) && tips.has(heads + short);
    return { baseRef: ambiguous ? ref : short, tip };
  };
  const settings = config.split("\0");
  for (const key of ["t3-merge-base-ref", "t3-merge-base", "gh-merge-base"]) {
    const prefix = "branch." + branch + "." + key + "\n";
    const name = settings.findLast((entry) => entry.startsWith(prefix))?.slice(prefix.length);
    if (!name) continue;
    const base = name.startsWith("refs/")
      ? resolve(name)
      : (resolve(heads + name) ?? resolve(remotes + name));
    if (base) return base;
  }
  const remote = sources.has("origin") ? "origin" : sources.values().next().value;
  if (remote) {
    const ref = defaults.get(remote);
    if (ref && tips.has(ref)) return resolve(ref);
  }
  for (const name of ["main", "master"]) {
    const base = (remote && resolve(remotes + remote + "/" + name)) || resolve(heads + name);
    if (base) return base;
  }
});

/** The branches and tags of the repository, the ones with the latest commits first. */
export const branchesEffect = Effect.fn("Git.branches")(function* (root: string) {
  const fields = [
    "refname",
    "HEAD",
    "worktreepath",
    "symref",
    "upstream:short",
    "upstream:track,nobracket",
  ];
  const [rows, moves] = yield* Effect.all(
    [
      command(root, [
        "for-each-ref",
        "--sort=-creatordate",
        "--format=" + fields.map((field) => `%(${field})`).join("%00"),
        heads,
        remotes,
        tags,
      ]),
      // A repository without commits has no history of HEAD.
      command(root, ["log", "--walk-reflogs", "--format=%gs", "-n", "300", "HEAD", "--"]).pipe(
        Effect.orElseSucceed(() => ""),
      ),
    ],
    { concurrency: 2 },
  );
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
});
export const branches = gitMethod(branchesEffect);

/** Changes branches or the checkout, and returns the files this removed. Never discards changes. */
export const branchActionEffect = Effect.fn("Git.branchAction")(function* (
  root: string,
  action: BranchAction,
) {
  if (!existsSync(join(root, ".git")))
    return yield* refused("git.branch", "Open the repository root to work with branches.");
  const found = yield* branchesEffect(root);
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
  const free = Effect.fn("Git.branchName")(function* (name: unknown) {
    if (typeof name !== "string" || !name || name.startsWith("-"))
      return yield* refused("git.branch", "Enter a branch name.");
    const valid = yield* command(root, ["check-ref-format", "--branch", name]).pipe(
      Effect.orElseSucceed(() => ""),
    );
    if (valid.trim() !== name)
      return yield* refused("git.branch", "Git does not allow this branch name.");
    if (local(name)) return yield* refused("git.branch", name + " already exists.");
    return name;
  });
  const run = (...args: string[]) =>
    command(root, args).pipe(Effect.catch((failure) => refused("git.branch", explain(failure.message))));
  const change = (...args: string[]) => run("switch", "--quiet", "--no-guess", ...args);

  const before = (yield* command(root, ["rev-parse", "--verify", "HEAD"]).pipe(
    Effect.orElseSucceed(() => ""),
  )).trim();
  switch (action.kind) {
    case "checkout": {
      const { ref, prefix, name } = yield* attempt("git.branch", () => known(action.ref));
      const short = name.slice(name.indexOf("/") + 1);
      if (prefix === tags) yield* change("--detach", ref);
      else if (prefix === heads) yield* change(name);
      else if (local(short)) yield* change(short);
      else yield* change("--create", short, "--track", ref);
      break;
    }
    case "revision": {
      const revision = String(action.revision).trim();
      const commit = yield* command(root, [
        "rev-parse",
        "--verify",
        "--quiet",
        "--end-of-options",
        revision + "^{commit}",
      ]).pipe(Effect.orElseSucceed(() => ""));
      if (!revision || !commit)
        return yield* refused("git.branch", "There is no tag or commit with this name.");
      yield* change("--detach", commit.trim());
      break;
    }
    case "create": {
      const name = yield* free(action.name);
      yield* change(
        "--create",
        name,
        ...(action.from
          ? ["--no-track", yield* attempt("git.branch", () => known(action.from!).ref)]
          : []),
      );
      break;
    }
    case "merge":
      yield* merge(root, yield* attempt("git.branch", () => known(action.ref).ref));
      break;
    case "update": {
      const upstream = yield* command(root, ["rev-parse", "--symbolic-full-name", "@{upstream}"]).pipe(
        Effect.orElseSucceed(() => ""),
      );
      if (!upstream)
        return yield* refused(
          "git.branch",
          "This branch does not track a remote branch yet. Push it first.",
        );
      yield* merge(root, upstream.trim());
      break;
    }
    case "rename":
      yield* run(
        "branch",
        "--move",
        yield* attempt("git.branch", () => own(action.ref)),
        yield* free(action.name),
      );
      return [];
    case "delete":
      yield* run(
        "branch",
        action.force ? "-D" : "-d",
        yield* attempt("git.branch", () => own(action.ref)),
      );
      return [];
    default:
      return yield* refused("git.branch", "Unknown branch action.");
  }
  return before ? yield* removedSinceEffect(root, before) : [];
});
export const branchAction = gitMethod((root: string, action: BranchAction) =>
  mutate(root, branchActionEffect(root, action)),
);

/** The files of a commit that a switch to another one took away. */
export const removedSinceEffect = Effect.fn("Git.removedSince")(function* (
  root: string,
  before: string,
) {
  const removed = yield* command(root, [
    "diff",
    "--name-only",
    "--no-renames",
    "--diff-filter=D",
    "-z",
    before,
    "HEAD",
  ]);
  return files(removed).filter((path) => !existsSync(join(root, path)));
});
export const removedSince = gitMethod(removedSinceEffect);

/** Merges into the checked out branch, or leaves everything as it was. */
const merge = Effect.fn("Git.merge")(function* (root: string, ref: string) {
  const unfinished = Effect.isSuccess(command(root, ["rev-parse", "--verify", "--quiet", "MERGE_HEAD"]));
  if (yield* unfinished) return yield* refused("git.merge", "Finish the merge in progress first.");
  const result = yield* Effect.result(command(root, ["merge", "--quiet", "--no-edit", ref]));
  if (Result.isSuccess(result)) return;
  if (!(yield* unfinished)) return yield* refused("git.merge", explain(result.failure.message));
  const conflicts = files(yield* command(root, ["diff", "--name-only", "--diff-filter=U", "-z"]));
  yield* command(root, ["merge", "--abort"]);
  if (!conflicts.length) return yield* refused("git.merge", explain(result.failure.message));
  return yield* refused(
    "git.merge",
    `Both branches changed ${listed(conflicts)}. Nothing was merged. Merge in a terminal to resolve this.`,
  );
});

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
