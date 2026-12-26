import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { checkoutPull, type PullCheckout, type PullHead } from "./pullCheckout";

let folder: string;
let root: string;
let theirs: string;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
function git(cwd: string, ...args: string[]) {
  const settings = ["user.name=Orbit", "user.email=orbit@example.invalid", "core.autocrlf=false"];
  const flags = [...settings, "commit.gpgSign=false"].flatMap((setting) => ["-c", setting]);
  const result = Bun.spawnSync(["git", ...flags, ...args], { cwd, env });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
}
/** Commits a file in someone else's clone and pushes it as `ref`. */
async function publish(name: string, ...refs: string[]) {
  await Bun.write(join(theirs, name), name);
  git(theirs, "add", ".");
  git(theirs, "commit", "-m", name);
  git(theirs, "push", "-q", "-f", "origin", ...refs.map((ref) => "HEAD:" + ref));
  return git(theirs, "rev-parse", "HEAD");
}
beforeEach(async () => {
  folder = await realpath(await mkdtemp(join(tmpdir(), "wcb-pull-")));
  const origin = join(folder, "origin.git");
  root = join(folder, "orbit");
  theirs = join(folder, "theirs");
  git(folder, "init", "-q", "--bare", "-b", "main", origin);
  git(folder, "clone", "-q", origin, theirs);
  git(theirs, "checkout", "-q", "-b", "main");
  await publish("README.md", "refs/heads/main");
  git(folder, "clone", "-q", origin, root);
});
afterEach(() => rm(folder, { recursive: true, force: true, maxRetries: 3 }));

const checkout = (pull: PullHead, place: PullCheckout["place"], more: Partial<PullCheckout> = {}) =>
  checkoutPull(root, { pull, place, busy: () => false, ...more });
const has = (at: string, name: string) => existsSync(join(at, name));

test("a branch of this repository opens in a worktree that tracks it, and again after new commits", async () => {
  const sha = await publish("search.ts", "refs/heads/feat/search", "refs/pull/7/head");
  const pull = { number: 7, head: "feat/search", sha };
  const made: string[] = [];
  const created = (...args: string[]) => void made.push(...args);
  await Bun.write(join(root, "README.md"), "unsaved work");
  const first = await checkout(pull, "worktree", { created });
  expect(first).toMatchObject({ branch: "feat/search", created: true, onHead: true, fork: false });
  expect(made).toEqual([first.root, "feat/search", sha]);
  expect(has(first.root, "search.ts")).toBeTrue();
  expect(git(first.root, "rev-parse", "--abbrev-ref", "@{upstream}")).toBe("origin/feat/search");
  expect(git(root, "branch", "--show-current")).toBe("main");
  expect(await Bun.file(join(root, "README.md")).text()).toBe("unsaved work");

  const next = await publish("tags.ts", "refs/heads/feat/search", "refs/pull/7/head");
  expect(await checkout({ ...pull, sha: next }, "worktree")).toEqual({ ...first, created: false });
  expect(git(first.root, "rev-parse", "HEAD")).toBe(next);
  await expect(checkout(pull, "checkout")).rejects.toThrow("is open in a worktree");
});

test("a branch whose worktree folder was deleted by hand opens again", async () => {
  const sha = await publish("search.ts", "refs/heads/search", "refs/pull/7/head");
  const pull = { number: 7, head: "search", sha };
  const other = await checkout(
    { number: 8, head: "tags", sha: await publish("tags.ts", "refs/heads/tags", "refs/pull/8/head") },
    "worktree",
  );
  const first = await checkout(pull, "worktree");
  for (const { root } of [first, other]) await rm(root, { recursive: true, force: true });
  const again = await checkout(pull, "worktree");
  expect(again).toMatchObject({ branch: "search", created: true, onHead: true });
  expect(has(again.root, "search.ts")).toBeTrue();
  await rm(again.root, { recursive: true, force: true });
  expect(await checkout(pull, "checkout")).toMatchObject({ root, branch: "search" });
  // The entry of another branch stays.
  expect(git(root, "worktree", "list")).toContain("[tags]");
});

test("a fork's branch gets a name of its own, also when it is called like one here", async () => {
  const main = git(root, "rev-parse", "main");
  const sha = await publish("fork.ts", "refs/pull/8/head");
  const done = await checkout({ number: 8, head: "main", sha }, "worktree");
  expect(done).toMatchObject({ branch: "pr-8/main", fork: true, onHead: true });
  expect(git(done.root, "rev-parse", "HEAD")).toBe(sha);
  expect(git(root, "rev-parse", "main")).toBe(main);
  expect(git(root, "config", "branch.pr-8/main.merge")).toBe("refs/pull/8/head");
  // GitLab keeps its merge requests elsewhere.
  const other = await publish("lab.ts", "refs/merge-requests/9/head");
  const lab = await checkout({ number: 9, head: "topic", sha: other }, "worktree");
  expect(lab).toMatchObject({ branch: "pr-9/topic", fork: true });
});

test("a service without such a copy has the branch itself, but not that of a fork", async () => {
  const sha = await publish("search.ts", "refs/heads/topic");
  const pull = { number: 3, head: "topic", sha: sha.slice(0, 12) };
  expect(await checkout(pull, "worktree")).toMatchObject({ branch: "topic", fork: false });
  const fork = { ...pull, head: "main", sha: "f".repeat(12) };
  await expect(checkout(fork, "worktree")).rejects.toThrow("comes from a fork");
});

test("here it switches the branch, takes along what fits and refuses what would be lost", async () => {
  const sha = await publish("search.ts", "refs/heads/search", "refs/pull/7/head");
  const pull = { number: 7, head: "search", sha };
  await Bun.write(join(root, "README.md"), "my change");
  await Bun.write(join(root, "search.ts"), "my file");
  await expect(checkout(pull, "checkout")).rejects.toThrow();
  expect(git(root, "branch", "--show-current")).toBe("main");
  expect(await Bun.file(join(root, "search.ts")).text()).toBe("my file");
  await rm(join(root, "search.ts"));
  const done = await checkout(pull, "checkout");
  expect(done).toMatchObject({ root, branch: "search", created: false, onHead: true, removed: [] });
  expect(await Bun.file(join(root, "README.md")).text()).toBe("my change");
  await expect(checkout(pull, "worktree")).rejects.toThrow("is open in the project folder");
  await expect(checkout(pull, "checkout", { busy: () => true })).rejects.toThrow("An agent is working");

  // The files the pull request does not have are gone, and named.
  git(root, "checkout", "-q", "README.md");
  await Bun.write(join(root, "local.ts"), "x");
  git(root, "checkout", "-q", "-b", "mine", "main");
  git(root, "add", ".");
  git(root, "commit", "-m", "Mine");
  expect((await checkout(pull, "checkout")).removed).toEqual(["local.ts"]);
});

test("commits of the user's own stay when the pull request was rewritten", async () => {
  const sha = await publish("search.ts", "refs/heads/search", "refs/pull/7/head");
  const pull = { number: 7, head: "search", sha };
  const { root: tree } = await checkout(pull, "worktree");
  await Bun.write(join(tree, "mine.ts"), "mine");
  git(tree, "add", ".");
  git(tree, "commit", "-m", "Mine");
  // One commit more than the pull request still holds all of it.
  expect((await checkout(pull, "worktree")).onHead).toBeTrue();
  const mine = git(tree, "rev-parse", "HEAD");
  git(theirs, "reset", "-q", "--hard", "HEAD~1");
  const rewritten = await publish("again.ts", "refs/heads/search", "refs/pull/7/head");
  const again = await checkout({ ...pull, sha: rewritten }, "worktree");
  expect(again).toMatchObject({ root: tree, onHead: false, created: false });
  expect(git(tree, "rev-parse", "HEAD")).toBe(mine);
});

test("a remote that does not answer says why, without a password", async () => {
  git(root, "remote", "set-url", "origin", "https://maya:secret@127.0.0.1:1/orbit.git");
  const failed = checkout({ number: 1, head: "topic", sha: "1" }, "worktree");
  await expect(failed).rejects.toThrow("Could not download the pull request.");
  await failed.catch((error) => expect(String(error)).not.toContain("secret"));
});
