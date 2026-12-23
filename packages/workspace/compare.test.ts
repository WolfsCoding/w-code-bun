import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "./index";

let folder: string, root: string, ws: Workspace;
function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const p = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (p.exitCode) throw Error(p.stderr.toString());
  return p.stdout.toString().trim();
}
const write = (path: string, text: string) => writeFileSync(join(root, path), text);
function commit(message: string) {
  git("add", ".");
  git("commit", "-m", message);
  return git("rev-parse", "HEAD");
}
const list = (files: { status: string; path: string }[]) => files.map((f) => f.status + " " + f.path);
beforeEach(() => {
  folder = realpathSync(mkdtempSync(join(tmpdir(), "wcb-compare-")));
  root = join(folder, "work");
  mkdirSync(join(root, "src"), { recursive: true });
  git("init", "-b", "main");
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.invalid",
    "commit.gpgSign": "false",
    "core.hooksPath": "/dev/null",
    "core.autocrlf": "false",
  }))
    git("config", key, value);
  ws = new Workspace(root);
});
afterEach(() => rmSync(folder, { recursive: true, force: true }));

test("a branch is compared from where it parted, with uncommitted and new files", async () => {
  write("kept.txt", "one\n");
  write("gone.txt", "gone\n");
  write("src/old name.ts", "export const name = 'a name long enough to match';\n");
  commit("Start");
  git("switch", "-c", "feature");
  write("kept.txt", "one\ntwo\n");
  commit("Add two");
  git("switch", "main");
  write("elsewhere.txt", "main only\n");
  commit("Move on");
  git("switch", "feature");
  git("mv", "src/old name.ts", "src/new name.ts");
  rmSync(join(root, "gone.txt"));
  write("kept.txt", "one\ntwo\nthree\n");
  write("new.txt", "new\n");

  const { ref, range, files } = await ws.compareBranch();
  expect(ref).toBe("refs/heads/main");
  expect(list(files)).toEqual(["D gone.txt", "M kept.txt", "? new.txt", "R src/new name.ts"]);
  expect(files[3].from).toBe("src/old name.ts");
  expect(files[0].deleted).toBeTrue();
  expect(await ws.rangeDiff(range!, "kept.txt")).toContain("\n one\n+two\n+three\n");
  expect(await ws.rangeDiff(range!, "new.txt")).toContain("\n+new\n");
  expect(await ws.rangeDiff(range!, "gone.txt")).toContain("\n-gone\n");
  expect(await ws.rangeDiff(range!, "src/new name.ts", "src/old name.ts")).toContain("rename from");
  expect(list((await ws.compareBranch("refs/heads/feature")).files)).toHaveLength(4);

  // The remote's default branch comes before a local main.
  git("update-ref", "refs/remotes/origin/trunk", "feature");
  git("symbolic-ref", "refs/remotes/origin/HEAD", "refs/remotes/origin/trunk");
  expect((await ws.compareBranch()).ref).toBe("refs/remotes/origin/trunk");
});

test("commits list newest first and open against their first parent", async () => {
  expect(await ws.commits()).toEqual([]);
  write("a.txt", "a\n");
  const first = commit("Start | with\x1f odd bytes");
  git("switch", "-c", "side");
  write("side.txt", "side\n");
  commit("Side");
  git("switch", "main");
  write("a.txt", "b\n");
  const second = commit("Change a");
  git("merge", "--no-ff", "-m", "Merge side", "side");
  const [merge, ...rest] = await ws.commits();
  expect(merge).toMatchObject({ subject: "Merge side", author: "Test" });
  expect(Math.abs(Date.now() - merge.time)).toBeLessThan(60_000);
  expect(rest).toHaveLength(3);
  expect(rest.at(-1)).toMatchObject({ id: first, short: first.slice(0, 7) });
  expect(list((await ws.commitFiles(merge.id)).files)).toEqual(["A side.txt"]);
  const { range, files } = await ws.commitFiles(second);
  expect(list(files)).toEqual(["M a.txt"]);
  write("a.txt", "later\n");
  expect(await ws.rangeDiff(range, "a.txt")).toContain("\n-a\n+b\n");
  const start = await ws.commitFiles(first);
  expect(list(start.files)).toEqual(["A a.txt"]);
  expect(await ws.rangeDiff(start.range, "a.txt")).toContain("\n+a\n");
});

test("a folder inside a repository compares only its own files", async () => {
  write("top.txt", "a");
  write("src/in.txt", "a");
  commit("Start");
  write("top.txt", "b");
  write("src/in.txt", "b");
  const id = commit("Both");
  const inner = new Workspace(join(root, "src"));
  const { range, files } = await inner.commitFiles(id);
  expect(list(files)).toEqual(["M in.txt"]);
  expect(await inner.rangeDiff(range, "in.txt")).toContain("+++ b/in.txt");
});

test("anything but a branch, a commit and a file in the folder is refused", async () => {
  write("a.txt", "a");
  const id = commit("Start");
  for (const ref of ["HEAD", "--output=x", "refs/heads/none"])
    await expect(ws.compareBranch(ref)).rejects.toThrow("branch");
  for (const bad of ["HEAD", "--output=x", id.slice(0, 7)]) {
    await expect(ws.commitFiles(bad)).rejects.toThrow("Choose a commit.");
    await expect(ws.rangeDiff({ base: bad }, "a.txt")).rejects.toThrow("Invalid comparison");
  }
  git("switch", "--orphan", "other");
  write("b.txt", "b");
  commit("Unrelated");
  await expect(ws.compareBranch("refs/heads/main")).rejects.toThrow("shares no history");
  writeFileSync(join(folder, "secret.txt"), "secret");
  symlinkSync(folder, join(root, "link"), "junction");
  expect(() => ws.rangeDiff({ base: id }, "link/secret.txt")).toThrow("Symlinks");
  expect(() => ws.rangeDiff({ base: id }, "../secret.txt")).toThrow("Invalid workspace path");
});
