import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from ".";

let folder: string, root: string, ws: Workspace;
function gitIn(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const p = Bun.spawnSync(["git", ...args], { cwd, env });
  if (p.exitCode) throw Error(p.stderr.toString());
  return p.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
const current = async () => (await ws.git()).branch;
const checkout = (name: string) => ws.branchAction({ kind: "checkout", ref: "refs/" + name });
const write = (path: string, text: string) => writeFileSync(join(root, path), text);
const read = (path: string) => readFileSync(join(root, path), "utf8");
function commit(text: string, path = "file.txt") {
  write(path, text);
  git("add", ".");
  git("commit", "-m", text);
}
function addOrigin() {
  const origin = join(folder, "origin.git");
  gitIn(folder, "init", "--bare", "-b", "main", origin);
  git("remote", "add", "origin", origin);
}
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "wcb-branches-")));
  root = join(folder, "work");
  gitIn(folder, "init", "-b", "main", root);
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
    "core.autocrlf": "false",
  }))
    git("config", key, value);
  ws = new Workspace(root);
  commit("main");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("review totals use the merge base, including pending files, and follow a moving remote", async () => {
  expect((await ws.git()).lines).toEqual({ added: 0, removed: 0 });
  git("branch", "topic");
  commit("only on main", "main.txt");
  git("checkout", "topic");
  commit("on topic\ntwo lines", "feature.ts");
  write("untracked.md", "notes");
  expect((await ws.git()).lines).toMatchObject({ baseRef: "main", added: 3, removed: 0 });
  git("update-ref", "refs/remotes/origin/trunk", "main");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  expect((await ws.git()).lines).toMatchObject({ baseRef: "origin/trunk", added: 3, removed: 0 });
  git("update-ref", "refs/remotes/origin/trunk", "HEAD");
  expect((await ws.git()).lines).toMatchObject({ baseRef: "origin/trunk", added: 1, removed: 0 });
  git("config", "branch.topic.t3-merge-base-ref", "refs/heads/main");
  expect((await ws.git()).lines).toMatchObject({ baseRef: "main", added: 3, removed: 0 });
  git("checkout", "--detach");
  expect((await ws.git()).lines?.baseRef).toBeUndefined();
});

test("the default branch compares to its remote counterpart", async () => {
  git("update-ref", "refs/remotes/origin/main", "HEAD");
  commit("updated");
  expect((await ws.git()).lines).toMatchObject({ baseRef: "origin/main", added: 1, removed: 1 });
});

test("creates a branch with the uncommitted changes and switches back", async () => {
  write("new.txt", "new");
  await ws.branchAction({ kind: "create", name: "feature/tags" });
  expect(await current()).toBe("feature/tags");
  expect((await ws.git()).changes).toEqual([{ path: "new.txt", status: "??" }]);
  await checkout("heads/main");
  expect(await current()).toBe("main");
  const { local, recent } = await ws.branches();
  expect(local.map((branch) => branch.name).sort()).toEqual(["feature/tags", "main"]);
  expect(recent).toEqual(["feature/tags", "main"]);
  for (const name of ["main", "", "-f", "@{-1}", "two words", "a..b"])
    await expect(ws.branchAction({ kind: "create", name })).rejects.toThrow();
  await expect(checkout("heads/HEAD~0")).rejects.toThrow("is gone");
  expect(await current()).toBe("main");
});

test("creates a branch from another one without moving the current branch", async () => {
  git("switch", "-c", "other");
  commit("other");
  git("switch", "main");
  await ws.branchAction({ kind: "create", name: "next", from: "refs/heads/other" });
  expect(await current()).toBe("next");
  expect(git("rev-parse", "next")).toBe(git("rev-parse", "other"));
});

test("returns the files that the other branch does not have", async () => {
  git("switch", "-c", "other");
  commit("other", "only ö.txt");
  expect(await checkout("heads/main")).toEqual(["only ö.txt"]);
  expect(await checkout("heads/other")).toEqual([]);
});

test("keeps uncommitted changes that the other branch would overwrite", async () => {
  git("switch", "-c", "other");
  commit("other");
  git("switch", "main");
  write("file.txt", "unfinished");
  const refused = "Commit or undo your changes first. The other branch has its own version of file.txt.";
  await expect(checkout("heads/other")).rejects.toThrow(refused);
  await expect(ws.branchAction({ kind: "merge", ref: "refs/heads/other" })).rejects.toThrow(refused);
  expect(await current()).toBe("main");
  expect(read("file.txt")).toBe("unfinished");
});

test("a remote branch gets a local one that tracks it", async () => {
  addOrigin();
  git("push", "--quiet", "origin", "main", "main:team/search");
  git("remote", "set-head", "origin", "main");
  expect((await ws.branches()).remote.sort()).toEqual(["origin/main", "origin/team/search"]);
  await checkout("remotes/origin/team/search");
  expect(await current()).toBe("team/search");
  commit("ahead");
  const own = (await ws.branches()).local.find((branch) => branch.name === "team/search");
  expect(own).toMatchObject({ upstream: "origin/team/search", ahead: 1, behind: 0 });
  // main exists already, so its remote one opens it.
  await checkout("remotes/origin/main");
  expect(await current()).toBe("main");
});

test("the default branch is the one of origin, else main or master", async () => {
  git("branch", "develop");
  expect((await ws.branches()).default).toBe("main");
  addOrigin();
  git("push", "--quiet", "origin", "main", "develop");
  git("remote", "set-head", "origin", "develop");
  expect((await ws.branches()).default).toBe("develop");
});

test("names the worktree that has a branch open", async () => {
  const tree = join(folder, "tree");
  git("worktree", "add", "--quiet", "-b", "busy", tree);
  const busy = (await ws.branches()).local.find((branch) => branch.name === "busy");
  expect(busy?.elsewhere).toBe(tree);
  await expect(checkout("heads/busy")).rejects.toThrow("This branch is open in the worktree");
});

test("opens tags and commits without a branch", async () => {
  git("tag", "v1");
  const first = git("rev-parse", "HEAD");
  commit("second");
  expect((await ws.branches()).tags).toEqual(["v1"]);
  await checkout("tags/v1");
  expect([await current(), git("rev-parse", "HEAD")]).toEqual(["(detached)", first]);
  await ws.branchAction({ kind: "revision", revision: "main" });
  expect([await current(), read("file.txt")]).toEqual(["(detached)", "second"]);
  for (const revision of ["", "nope", "--all"])
    await expect(ws.branchAction({ kind: "revision", revision })).rejects.toThrow("There is no tag");
});

test("a merge with conflicts leaves everything as it was", async () => {
  commit("notes", "notes.txt");
  git("switch", "-c", "other");
  commit("theirs");
  git("switch", "main");
  commit("ours");
  write("notes.txt", "unfinished");
  const before = git("rev-parse", "HEAD");
  const merge = () => ws.branchAction({ kind: "merge", ref: "refs/heads/other" });
  await expect(merge()).rejects.toThrow("Both branches changed file.txt. Nothing was merged.");
  expect([git("rev-parse", "HEAD"), read("file.txt"), read("notes.txt")]).toEqual([
    before,
    "ours",
    "unfinished",
  ]);
  expect(git("status", "--short")).toBe("M notes.txt");

  // A merge the user started in a terminal is theirs to finish.
  Bun.spawnSync(["git", "merge", "other"], { cwd: root });
  await expect(merge()).rejects.toThrow("Finish the merge in progress first.");
  expect(git("rev-parse", "MERGE_HEAD")).toBe(git("rev-parse", "other"));
});

test("updates from the tracked branch", async () => {
  await expect(ws.branchAction({ kind: "update" })).rejects.toThrow("does not track");
  addOrigin();
  git("push", "--quiet", "--set-upstream", "origin", "main");
  commit("newer");
  git("push", "--quiet");
  git("reset", "--quiet", "--hard", "HEAD~1");
  await ws.branchAction({ kind: "update" });
  expect(read("file.txt")).toBe("newer");
});

test("renames branches and keeps unmerged ones until told otherwise", async () => {
  git("switch", "-c", "other");
  commit("other");
  git("switch", "main");
  await ws.branchAction({ kind: "rename", ref: "refs/heads/other", name: "better" });
  const remove = { kind: "delete", ref: "refs/heads/better" } as const;
  await expect(ws.branchAction(remove)).rejects.toThrow("better has commits that are not merged");
  await ws.branchAction({ ...remove, force: true });
  expect((await ws.branches()).local.map((branch) => branch.name)).toEqual(["main"]);
  await expect(
    ws.branchAction({ kind: "delete", ref: "refs/heads/main", force: true }),
  ).rejects.toThrow();
  git("tag", "v1");
  await expect(ws.branchAction({ kind: "delete", ref: "refs/tags/v1" })).rejects.toThrow("Only local");
});

test("a repository without commits can start on another branch", async () => {
  const empty = join(folder, "empty");
  gitIn(folder, "init", "-b", "main", empty);
  const fresh = new Workspace(empty);
  expect(await fresh.branches()).toEqual({ local: [], remote: [], tags: [], recent: [] });
  await fresh.branchAction({ kind: "create", name: "next" });
  expect((await fresh.git()).branch).toBe("next");
});
