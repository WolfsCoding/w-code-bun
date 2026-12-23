import { afterEach, beforeEach, expect, setDefaultTimeout, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { restack } from "./restack";

// Each test runs dozens of Git commands, which are slow to start on Windows.
setDefaultTimeout(20_000);
let folder: string, root: string, origin: string;
function gitIn(cwd: string, ...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const p = Bun.spawnSync(["git", ...args], { cwd, env });
  if (p.exitCode) throw Error(p.stderr.toString());
  return p.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
function commit(name: string, text = name) {
  writeFileSync(join(root, name), text + "\n");
  git("add", ".");
  git("commit", "-m", text);
}
/** The subjects a branch of origin adds to another one, the oldest first. */
const added = (branch: string, to: string) =>
  gitIn(origin, "log", "--reverse", "--format=%s", `${to}..${branch}`).split("\n");
const layers = (...heads: string[]) =>
  heads.map((head, i) => ({ number: i + 1, head, sha: gitIn(origin, "rev-parse", head) }));

beforeEach(() => {
  folder = mkdtempSync(join(tmpdir(), "wcb-restack-test-"));
  origin = join(folder, "origin.git");
  root = join(folder, "work");
  gitIn(folder, "init", "--bare", "-b", "main", origin);
  gitIn(folder, "init", "-b", "main", root);
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
  }))
    git("config", key, value);
  git("remote", "add", "origin", origin);
  commit("base");
  for (const [branch, ...files] of [
    ["one", "a1", "a2"],
    ["two", "b"],
    ["three", "c"],
  ]) {
    git("switch", "-c", branch);
    for (const file of files) commit(file);
  }
  git("switch", "main");
  commit("news");
  git("push", "origin", "main", "one", "two", "three");
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("each branch of a stack moves onto the one below it and keeps only its own commits", async () => {
  const before = git("for-each-ref", "refs/heads");
  await restack(root, { base: "main", layers: layers("one", "two", "three") });
  expect(added("one", "main")).toEqual(["a1", "a2"]);
  expect(added("two", "one")).toEqual(["b"]);
  expect(added("three", "two")).toEqual(["c"]);
  expect(gitIn(origin, "log", "-1", "--format=%an %cn", "three")).toBe("Test Test");
  expect(git("for-each-ref", "refs/heads")).toBe(before);
  expect(git("status", "--porcelain")).toBe("");
  const done = layers("one", "two", "three");
  await restack(root, { base: "main", layers: done });
  expect(layers("one", "two", "three")).toEqual(done);
});

test("the commits of a squashed pull request below do not come back", async () => {
  git("merge", "--squash", "one");
  git("commit", "-m", "One (#1)");
  git("push", "origin", "main");
  const [one, ...rest] = layers("one", "two", "three");
  await restack(root, { base: "main", layers: rest, merged: one.sha });
  expect(added("two", "main")).toEqual(["b"]);
  expect(added("three", "two")).toEqual(["c"]);
});

test("a conflict stops there, names the pull request and keeps what is done", async () => {
  commit("b", "other text");
  git("push", "origin", "main");
  const [one, two, three] = layers("one", "two", "three");
  const failed = restack(root, { base: "main", layers: [one, two, three] });
  await expect(failed).rejects.toThrow(/^#2 conflicts with .* Already rebased: #1\.$/);
  expect(added("one", "main")).toEqual(["a1", "a2"]);
  expect(layers("one", "two", "three").slice(1)).toEqual([two, three]);
});

test("commits that someone pushed in the meantime are not overwritten", async () => {
  const seen = layers("one", "two");
  git("switch", "one");
  commit("late");
  git("push", "origin", "one");
  await expect(restack(root, { base: "main", layers: seen })).rejects.toThrow("Someone pushed to one");
  expect(added("one", "main")).toEqual(["a1", "a2", "late"]);
});
