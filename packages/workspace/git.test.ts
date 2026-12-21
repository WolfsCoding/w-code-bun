import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "./index";

let root: string, ws: Workspace;
function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const p = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (p.exitCode) throw Error(p.stderr.toString());
  return p.stdout.toString();
}
const write = (path: string, text: string) => writeFileSync(join(root, path), text);
const checkout = async () => (await ws.git()).checkout!;
async function change(kind: "stage" | "unstage", ...paths: string[]) {
  return ws.gitAction({ kind, paths, revision: (await checkout()).revision });
}
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wcb-changes-"));
  ws = new Workspace(root);
  git("init", "-b", "local");
  for (const [key, value] of Object.entries({
    "user.name": "Test",
    "user.email": "test@example.invalid",
    "commit.gpgSign": "false",
    "core.autocrlf": "false",
    "core.hooksPath": "/dev/null",
  }))
    git("config", key, value);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));

test("stages literal paths and separates HEAD, index and disk even on an unborn branch", async () => {
  const path = "-[a] file.txt";
  write(path, "index\n");
  write("-a file.txt", "untouched\n");
  await change("stage", path);
  expect(git("ls-files").trim()).toBe(path);
  write(path, "working\n");
  expect(await ws.diff(path, "staged")).toContain("+index");
  expect(await ws.diff(path, "unstaged")).toContain("-index\n+working");
  await change("unstage", path);
  expect(git("ls-files")).toBe("");
  expect(await ws.diff(path, "unstaged")).toContain("+working");
  git("add", ".");
  git("commit", "-m", "base");
  write(path, "second\n");
  await change("stage", path);
  write(path, "third\n");
  const current = await checkout();
  expect(current.staged[0].status).toBe("M");
  expect(current.unstaged[0].status).toBe("M");
  expect(await ws.diff(path, "staged")).toContain("-working\n+second");
  expect(await ws.diff(path, "unstaged")).toContain("-second\n+third");
  await ws.gitAction({
    kind: "commit",
    revision: current.revision,
    message: "Only staged",
    options: { signOff: true, author: "Demo <demo@example.invalid>" },
  });
  expect(git("show", "HEAD:" + path)).toBe("second\n");
  expect(git("log", "-1", "--format=%an %B")).toContain("Demo Only staged");
  expect(git("log", "-1", "--format=%B")).toContain("Signed-off-by: Test");
  expect((await ws.read(path)).text).toBe("third\n");
});

test("rejects stale changes including same-status edits, invalid paths, pending operations and concurrent writes", async () => {
  write("one", "first");
  const revision = (await checkout()).revision;
  write("one", "second");
  await expect(ws.gitAction({ kind: "stage", paths: ["one"], revision })).rejects.toThrow(/changed/);
  for (const paths of [[], ["one", "../other"], [".git/config"], ["."], ["missing"]]) {
    await expect(change("stage", ...paths)).rejects.toThrow();
  }
  expect(git("ls-files")).toBe("");
  const input = { kind: "stage" as const, paths: ["one"], revision: (await checkout()).revision };
  const writes = await Promise.allSettled([ws.gitAction(input), ws.gitAction(input)]);
  expect(writes.filter((w) => w.status === "fulfilled")).toHaveLength(1);
  write(".git/BISECT_LOG", "test");
  await expect(change("unstage", "one")).rejects.toThrow(/operation/);
});

test("unstages both sides of renames, handles deletions and restricts writes in subfolders", async () => {
  await ws.save("src/a", "old\n", null);
  write("gone", "delete\n");
  git("add", ".");
  git("commit", "-m", "base");
  git("mv", "src/a", "src/a b");
  unlinkSync(join(root, "gone"));
  const rename = (await checkout()).staged[0];
  expect(rename.from).toBe("src/a");
  expect(await ws.diff(rename.path, "staged", rename.from)).toContain("rename from src/a");
  await expect(ws.diff(rename.path, "staged", "../outside")).rejects.toThrow();
  const sub = new Workspace(join(root, "src"));
  const revision = (await sub.git()).checkout!.revision;
  await expect(sub.gitAction({ kind: "unstage", paths: ["a b"], revision })).rejects.toThrow(/root/);
  await change("unstage", "src/a b");
  expect(git("diff", "--cached")).toBe("");
  expect((await ws.read("src/a b")).text).toBe("old\n");
  expect(await ws.diff("gone", "unstaged")).toContain("-delete");
  await change("stage", "gone", "src/a", "src/a b");
  expect(await ws.diff("gone", "staged")).toContain("-delete");
  expect((await checkout()).unstaged).toHaveLength(0);
});

test("commit checks fail closed and retain the index", async () => {
  write("file", "TODO: demo  \n");
  await change("stage", "file");
  const revision = (await checkout()).revision;
  for (const options of [{ todos: true }, { whitespace: true }, { author: "bad" }]) {
    await expect(ws.gitAction({ kind: "commit", message: "demo", revision, options })).rejects.toThrow();
  }
  expect((await checkout()).head).toBe("");
  write("other", "new");
  git("add", ".");
  await expect(ws.gitAction({ kind: "commit", message: "demo", revision, options: {} })).rejects.toThrow(
    /changed/,
  );
  expect((await checkout()).staged).toHaveLength(2);
});
