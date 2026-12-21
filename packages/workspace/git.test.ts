import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, unlinkSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from "./index";
import { hunkId, textHunks } from "./git-hunks";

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

async function selectHunk(path: string, scope: "staged" | "unstaged", hunk: number) {
  const state = await checkout();
  const entry = state[scope].find((item) => item.path === path)!;
  const { header, hunks } = textHunks(entry, await ws.diff(path, scope))!;
  return {
    kind: scope === "unstaged" ? ("stageHunk" as const) : ("unstageHunk" as const),
    revision: state.revision,
    path,
    hunk,
    hunkId: await hunkId(scope, header, hunks[hunk]),
  };
}

test("stages and reverses only the selected hunk with shifted lines, CRLF and no final newline", async () => {
  const path = "-[a] file.txt";
  const gap = Array.from({ length: 16 }, (_, i) => "line " + i).join("\r\n");
  const base = "start\r\n" + gap + "\r\nend";
  const first = base.replace("start", "first\r\ninserted");
  const last = base.replace("end", "last");
  const both = first.replace("end", "last");
  write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  git("config", "diff.noprefix", "true");
  git("config", "diff.context", "0");
  write(path, both);
  const index = () => git("show", ":" + path);
  await ws.gitAction(await selectHunk(path, "unstaged", 1));
  expect(index()).toBe(last);
  expect(await ws.diff(path, "unstaged")).not.toContain("+last");
  expect(await ws.diff(path, "staged")).not.toContain("+inserted");
  expect((await ws.read(path)).text).toBe(both);
  await ws.gitAction(await selectHunk(path, "unstaged", 0));
  expect(index()).toBe(both);
  await ws.gitAction(await selectHunk(path, "staged", 1));
  expect(index()).toBe(first);
  expect((await ws.read(path)).text).toBe(both);
  await ws.gitAction(await selectHunk(path, "staged", 0));
  expect(index()).toBe(base);
  expect((await ws.read(path)).text).toBe(both);
  expect(git("diff", "--cached")).toBe("");
});

test("rejects stale checkout, changed hunk, wrong ordinal, other path and unsupported inputs", async () => {
  const base = "before\n" + "middle\n".repeat(12) + "after\n";
  for (const path of ["a", "b", "binary", "gone"]) write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  write("a", "old\n" + base + "added\n");
  write("b", "old\n" + base + "added\n");
  write("binary", "hello\0world");
  write("untracked", "new\n");
  unlinkSync(join(root, "gone"));
  const action = await selectHunk("a", "unstaged", 0);
  for (const patch of [
    { hunk: 1 },
    { hunk: -1 },
    { hunk: 0.5 },
    { hunkId: "invented" },
    { path: "b" },
    { path: "../outside" },
    { path: "untracked" },
    { path: "binary" },
    { path: "gone" },
    { kind: "unstageHunk" as const },
  ])
    await expect(ws.gitAction({ ...action, ...patch })).rejects.toThrow();
  write("a", "newer\n" + base + "added\n");
  await expect(ws.gitAction(action)).rejects.toThrow(/Git status changed/);
  await expect(ws.gitAction({ ...action, revision: (await checkout()).revision })).rejects.toThrow(
    /Hunk changed/,
  );
  expect(git("diff", "--cached")).toBe("");
  expect((await ws.read("a")).text).toBe("newer\n" + base + "added\n");
});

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
