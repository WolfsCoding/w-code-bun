import { afterEach, beforeEach, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { lossSummary } from "@w-code/contracts/worktree";
import { repositories } from "./repositories";
import { inspectWorktree, removeWorktree, restoreWorktree } from "./worktreeRemoval";
import { addRepositories, joinable, restoreRepositories } from "./worktreeRepositories";
import { resolveWorktree, worktrees } from "./worktrees";

let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let folder: string;
const branch = "w/tags";
const git = (path: string, ...args: string[]) => project.git("-C", path, ...args);
async function repository(path: string, main = "main") {
  const home = join(root, path);
  await mkdir(home, { recursive: true });
  git(home, "init", "-q", "-b", main);
  git(home, "config", "core.autocrlf", "false");
  await Bun.write(join(home, "a.txt"), "one\n");
  git(home, "add", ".");
  git(home, "commit", "-qm", "One");
  return home;
}
const add = (...paths: string[]) =>
  addRepositories(root, folder, paths, { branch, ref: "release", ignored: [] });
const review = () => inspectWorktree(root, folder);
async function remove() {
  const reviewed = await review();
  return removeWorktree(reviewed, { fingerprint: reviewed.loss.fingerprint }, () => {});
}
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  await Bun.write(join(root, ".gitignore"), "packages/\n");
  project.git("add", ".gitignore");
  project.git("commit", "-m", "Ignore packages");
  await repository("api");
  await repository("packages/core", "trunk");
  await mkdir(join(root, "empty"));
  git(join(root, "empty"), "init", "-q");
  const base = (await worktrees(root)).bases.find((item) => item.ref === "main")!;
  folder = await resolveWorktree(root, { kind: "create", branch, ...base });
});
afterEach(async () => {
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
});

test("the picked repositories get the thread's branch, each from a base of its own", async () => {
  git(join(root, "api"), "branch", "release");
  await Bun.write(join(root, "api/a.txt"), "two\n");
  git(join(root, "api"), "commit", "-qam", "Two");
  expect(await joinable(root, [])).toEqual([
    { path: "api", branches: ["main", "release"] },
    { path: "packages/core", branches: ["trunk"] },
  ]);
  await add("api", "packages/core");
  expect(await Bun.file(join(folder, "api/a.txt")).text()).toBe("one\n");
  const found = await repositories(folder, [], true);
  expect(found.map(({ path, branch }) => [path, branch])).toEqual([
    ["", branch],
    ["api", branch],
    ["packages/core", branch],
  ]);
  expect(git(join(root, "api"), "branch", "--show-current")).toBe("main");
});

test("a failure leaves neither worktrees nor branches in the repositories", async () => {
  git(join(root, "packages/core"), "branch", branch);
  await expect(add("api", "packages/core")).rejects.toThrow(
    "packages/core already has a branch w/tags.",
  );
  await expect(add("api", "gone")).rejects.toThrow("There is no repository at gone anymore.");
  expect(existsSync(join(folder, "api"))).toBeFalse();
  expect(git(join(root, "api"), "branch", "--list", branch)).toBe("");
  expect(git(join(root, "api"), "worktree", "list").split("\n")).toHaveLength(1);
});

test("clean repositories go with the worktree, keep their commits and come back with it", async () => {
  await add("api", "packages/core");
  await Bun.write(join(folder, "api/b.txt"), "new\n");
  git(join(folder, "api"), "add", ".");
  git(join(folder, "api"), "commit", "-qm", "New");
  const commit = git(join(folder, "api"), "rev-parse", "HEAD");
  const { loss } = await review();
  expect(lossSummary(loss)).toEqual([]);
  expect(await remove()).toBeUndefined();
  expect(existsSync(folder)).toBeFalse();
  expect(git(join(root, "api"), "rev-parse", branch)).toBe(commit);
  expect(git(join(root, "api"), "worktree", "list").split("\n")).toHaveLength(1);
  expect(await Bun.file(join(root, "api/a.txt")).text()).toBe("one\n");

  await restoreWorktree(root, folder, branch, loss.head);
  expect(await restoreRepositories(root, folder, branch, [])).toEqual([]);
  expect(await Bun.file(join(folder, "api/b.txt")).text()).toBe("new\n");
  expect(existsSync(join(folder, "packages/core/a.txt"))).toBeTrue();
});

test("a tag with the name of a branch does not hide the branch", async () => {
  const api = join(root, "api");
  git(api, "branch", "release");
  git(api, "tag", "release");
  await Bun.write(join(api, "a.txt"), "two\n");
  git(api, "commit", "-qam", "Two");
  await add("api");
  expect(await Bun.file(join(folder, "api/a.txt")).text()).toBe("one\n");
  git(api, "tag", branch);
  const { loss } = await review();
  await remove();
  await restoreWorktree(root, folder, branch, loss.head);
  expect(await restoreRepositories(root, folder, branch, [])).toEqual([]);
  expect(existsSync(join(folder, "api/a.txt"))).toBeTrue();
});

test("work that only a repository in the worktree has is named before it goes", async () => {
  await add("api", "packages/core");
  await Bun.write(join(folder, "api/a.txt"), "edited\n");
  git(join(folder, "packages/core"), "checkout", "-q", "--detach");
  git(join(folder, "packages/core"), "commit", "-q", "--allow-empty", "-m", "Lost");
  const { loss } = await review();
  expect(loss.repositories).toEqual([
    { path: "api", note: "files no commit has" },
    { path: "packages/core", note: "1 commit no branch has" },
  ]);
  const reviewed = await review();
  await Bun.write(join(folder, "api/a.txt"), "edited again\n");
  await expect(
    removeWorktree(reviewed, { fingerprint: reviewed.loss.fingerprint }, () => {}),
  ).rejects.toThrow("It was put back.");
  expect(await Bun.file(join(folder, "api/a.txt")).text()).toBe("edited again\n");
  expect(git(join(folder, "api"), "branch", "--show-current")).toBe(branch);
});
