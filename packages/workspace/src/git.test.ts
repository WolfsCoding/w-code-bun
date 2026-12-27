import { afterEach, beforeEach, expect, test } from "bun:test";
import {
  lstatSync,
  mkdtempSync,
  readFileSync,
  renameSync,
  rmSync,
  unlinkSync,
  utimesSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from ".";
import { savingStatus } from "./git";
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

test("a slow status saves what Git learned, and never hides a change or gets in Git's way", async () => {
  const index = join(root, ".git/index");
  const at = (path: string, time: number) => utimesSync(path, time, time);
  const status = async () => (await savingStatus(root)).split("\0").filter((row) => !/^#|^$/.test(row));
  for (const name of ["a.ts", "b.ts"]) {
    write(name, "same\n");
    at(join(root, name), 1e9);
  }
  git("add", ".");
  git("commit", "-m", "First");
  expect(await status()).toEqual([]);
  const settled = readFileSync(index);

  // New times, same contents: Git reads the files once, and its index knows them from then on.
  at(join(root, "a.ts"), 1.1e9);
  expect(git("diff-files", "--name-only")).toBe("a.ts\n");
  expect(await status()).toEqual([]);
  expect(readFileSync(index)).not.toEqual(settled);
  expect(git("diff-files", "--name-only")).toBe("");
  const saved = lstatSync(index).mtimeMs;
  expect(await status()).toEqual([]);
  expect(lstatSync(index).mtimeMs).toBe(saved);

  // A change within the same moment and of the same size as what the index knows.
  at(index, 1.1e9);
  write("a.ts", "SAME\n");
  at(join(root, "a.ts"), 1.1e9);
  at(join(root, "b.ts"), 1.2e9);
  for (let i = 0; i < 2; i++) expect(await status()).toEqual([expect.stringContaining(" a.ts")]);

  // While a command of someone else holds the lock, nothing is saved and the lock stays.
  at(join(root, "b.ts"), 1.3e9);
  write(".git/index.lock", "theirs");
  const locked = readFileSync(index);
  expect(await status()).toEqual([expect.stringContaining(" a.ts")]);
  expect(readFileSync(index)).toEqual(locked);
  expect(readFileSync(index + ".lock", "utf8")).toBe("theirs");
  unlinkSync(index + ".lock");
});

test("staged indentation uses a literal index entry independently of disk", async () => {
  const file = "-sample[1].ts";
  write(file, "if (ok) {\n  call();\n}\n");
  write("-sample1.ts", "\tcall();\n");
  git("add", ".");
  write(file, "if (ok) {\n    other();\n}\n");
  expect(await ws.indexIndentation(file)).toEqual({ label: "2 spaces", tabSize: 2 });
  expect(await ws.indexIndentation("-sample1.ts")).toEqual({ label: "Tab Size: 4", tabSize: 4 });
  git("--literal-pathspecs", "add", "--", file);
  unlinkSync(join(root, file));
  expect(await ws.indexIndentation(file)).toEqual({ label: "4 spaces", tabSize: 4 });
  expect(await ws.indexIndentation("missing")).toBeNull();
  await expect(ws.indexIndentation("../secret")).rejects.toThrow("Invalid workspace path");
  await expect(ws.indexIndentation(".git/config")).rejects.toThrow("Invalid workspace path");
});

test("staged indentation ignores binary, invalid, oversized and non-regular blobs", async () => {
  write("binary", "a\0b");
  writeFileSync(join(root, "invalid"), new Uint8Array([0xff, 0xfd]));
  write("large", "a".repeat(1024 * 1024 + 1));
  git("add", ".");
  write("large", "small");
  const object = git("rev-parse", ":binary").trim();
  git("update-index", "--add", "--cacheinfo", "120000," + object + ",link");
  for (const path of ["binary", "invalid", "large", "link"])
    expect(await ws.indexIndentation(path)).toBeNull();
});

test("a submodule update is a patch, whatever format the user's Git shows it in", async () => {
  const [before, after] = ["a", "b"].map((digit) => digit.repeat(40));
  git("update-index", "--add", "--cacheinfo", `160000,${before},lib`);
  git("commit", "-m", "Add lib");
  git("update-index", "--cacheinfo", `160000,${after},lib`);
  git("config", "diff.submodule", "log");
  expect(await ws.diff("lib", "staged")).toContain(
    `-Subproject commit ${before}\n+Subproject commit ${after}`,
  );
});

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

async function selectLines(path: string, scope: "staged" | "unstaged", lines: number[], hunk = 0) {
  return {
    ...(await selectHunk(path, scope, hunk)),
    kind: scope === "unstaged" ? ("stageLines" as const) : ("unstageLines" as const),
    lines,
  };
}

async function selectSet(path: string, scope: "staged" | "unstaged", picks: [number, number[]][]) {
  const state = await checkout();
  const entry = state[scope].find((item) => item.path === path)!;
  const patch = textHunks(entry, await ws.diff(path, scope))!;
  const hunks = await Promise.all(
    picks.map(async ([hunk, lines]) => ({
      hunk,
      lines,
      hunkId: await hunkId(scope, patch.header, patch.hunks[hunk]),
    })),
  );
  return {
    kind: scope === "unstaged" ? ("stageLines" as const) : ("unstageLines" as const),
    path,
    revision: state.revision,
    hunks,
  };
}

test("one patch accounts for selected line offsets across hunks while skipping an intervening edit", async () => {
  const path = "multi [1].txt";
  const gap = Array.from({ length: 14 }, (_, i) => "context " + i + "\r\n").join("");
  const base = gap + "middle\r\n" + gap + "old A\r\nold B";
  const disk =
    "one\r\ntwo\r\n" +
    base.replace("middle", "unselected").replace("old A", "new A").replace("old B", "new B");
  write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  write(path, disk);
  const index = () => git("show", ":" + path);
  await ws.gitAction(
    await selectSet(path, "unstaged", [
      [0, [1]],
      [2, [0, 2]],
    ]),
  );
  expect(index()).toBe("two\r\n" + base.replace("old A", "new A"));
  expect((await ws.read(path)).text).toBe(disk);
  expect(await ws.diff(path, "unstaged")).toContain("+unselected");
  await ws.gitAction(
    await selectSet(path, "staged", [
      [0, [0]],
      [1, [0, 1]],
    ]),
  );
  expect(index()).toBe(base);
  expect(git("diff", "--cached")).toBe("");
  expect((await ws.read(path)).text).toBe(disk);

  // Reverse a subset from two hunks of the full staged file. The middle edit stays staged.
  git("add", ".");
  await ws.gitAction(
    await selectSet(path, "staged", [
      [0, [0]],
      [2, [1, 3]],
    ]),
  );
  expect(index()).toBe("two\r\n" + base.replace("middle", "unselected").replace("old A", "new A"));
  expect((await ws.read(path)).text).toBe(disk);
  expect(git("show", "HEAD:" + path)).toBe(base);
});

test("invalid or stale multi-hunk requests fail as a unit in either direction", async () => {
  const path = "pairs";
  const base = "start\n" + "middle\n".repeat(12) + "end\n";
  const disk = base.replace("start", "first").replace("end", "last");
  write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  write(path, disk);
  for (const scope of ["unstaged", "staged"] as const) {
    if (scope === "staged") git("add", ".");
    const action = await selectSet(path, scope, [
      [0, [0, 1]],
      [1, [0, 1]],
    ]);
    const [a, b] = action.hunks;
    for (const hunks of [
      null,
      [],
      [a, null],
      [a, a],
      [b, a],
      [a, { ...b, hunk: 2 }],
      [a, { ...b, hunk: -1 }],
      [a, { ...b, hunkId: a.hunkId }],
      [a, { ...b, lines: [] }],
      [a, { ...b, lines: [1, 1] }],
      [a, { ...b, lines: [12] }],
      [a, { ...b, path: "other" }],
      [a, { ...b, patch: "invalid" }],
    ])
      await expect(ws.gitAction({ ...action, hunks: hunks as typeof action.hunks })).rejects.toThrow();
    for (const extra of [a, { patch: "invalid" }, { paths: ["other"] }]) {
      const mixed = { ...action, ...extra };
      await expect(ws.gitAction(mixed)).rejects.toThrow(/Invalid hunk selection/);
    }
    const stale = { ...action, revision: "stale" };
    await expect(ws.gitAction(stale)).rejects.toThrow(/Git status changed/);
    expect(git("show", ":" + path)).toBe(scope === "staged" ? disk : base);
    expect((await ws.read(path)).text).toBe(disk);
  }
});

test("stages and unstages adjacent replacements and separate edits within one hunk", async () => {
  const path = "src [1].txt";
  const base = "old A\r\nold B\r\nkeep\r\nold C\r\n";
  const edited = "new A\r\nnew B\r\nkeep\r\nnew C\r\n";
  write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  write(path, edited);
  const index = () => git("show", ":" + path);
  // -A -B +A +B, context, -C +C
  await ws.gitAction(await selectLines(path, "unstaged", [0, 2, 4, 5]));
  expect(index()).toBe("new A\r\nold B\r\nkeep\r\nnew C\r\n");
  expect((await ws.read(path)).text).toBe(edited);
  await ws.gitAction(await selectLines(path, "unstaged", [0, 1]));
  expect(index()).toBe(edited);
  await ws.gitAction(await selectLines(path, "staged", [0, 2]));
  expect(index()).toBe("old A\r\nnew B\r\nkeep\r\nnew C\r\n");
  expect((await ws.read(path)).text).toBe(edited);
  await ws.gitAction(await selectLines(path, "staged", [2, 3]));
  expect(index()).toBe("old A\r\nnew B\r\nkeep\r\nold C\r\n");
  expect(git("show", "HEAD:" + path)).toBe(base);
});

test("single additions and deletions in a shifted hunk preserve disk bytes and final newline markers", async () => {
  const path = "list";
  const gap = "anchor\n".repeat(12);
  const base = gap + "alpha\nbeta\nkeep\nend";
  const edited = "start\n" + gap + "keep\none\ntwo\nend";
  write(path, base);
  git("add", ".");
  git("commit", "-m", "base");
  write(path, edited);
  const index = () => git("show", ":" + path);
  await ws.gitAction(await selectLines(path, "unstaged", [1, 2], 1));
  expect(index()).toBe(gap + "alpha\nkeep\none\nend");
  await ws.gitAction(await selectLines(path, "staged", [0]));
  expect(index()).toBe(gap + "alpha\nbeta\nkeep\none\nend");
  await ws.gitAction(await selectLines(path, "staged", [0]));
  expect(index()).toBe(base);
  expect((await ws.read(path)).text).toBe(edited);
});

test("line selection handles empty index files and a final line without a newline", async () => {
  const path = "empty";
  write(path, "");
  git("add", ".");
  git("commit", "-m", "base");
  write(path, "first\nsecond\nlast");
  await ws.gitAction(await selectLines(path, "unstaged", [0, 2]));
  expect(git("show", ":" + path)).toBe("first\nlast");
  await ws.gitAction(await selectLines(path, "staged", [0]));
  expect(git("show", ":" + path)).toBe("last");
  await ws.gitAction(await selectLines(path, "staged", [0]));
  expect(git("diff", "--cached")).toBe("");
  expect((await ws.read(path)).text).toBe("first\nsecond\nlast");
});

test("line selection refuses invalid ordinals, stale state, wrong identity and unsupported files", async () => {
  const path = "file";
  write(path, "before\nlast");
  git("add", ".");
  git("commit", "-m", "base");
  write(path, "after\nchanged");
  write("untracked", "new");
  const action = await selectLines(path, "unstaged", [0, 2]);
  for (const lines of [[], [-1], [4], [1, 1], [0.5], [0, 9], ["0"], null, undefined]) {
    await expect(ws.gitAction({ ...action, lines: lines as number[] })).rejects.toThrow(
      /Select changed lines/,
    );
  }
  await expect(ws.gitAction({ ...action, lines: [3] })).rejects.toThrow(/final newline/);
  await expect(ws.gitAction({ ...action, hunkId: "wrong" })).rejects.toThrow(/Hunk changed/);
  await expect(ws.gitAction({ ...action, path: "untracked" })).rejects.toThrow();
  await expect(ws.gitAction({ ...action, path: "../other" })).rejects.toThrow();
  write(path, "external\nchanged");
  await expect(ws.gitAction(action)).rejects.toThrow(/Git status changed/);
  await expect(ws.gitAction({ ...action, revision: (await checkout()).revision })).rejects.toThrow(
    /Hunk changed/,
  );
  expect(git("diff", "--cached")).toBe("");
  expect((await ws.read(path)).text).toBe("external\nchanged");
});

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

test("a commit message sees the staged changes, or every change when nothing is staged", async () => {
  write("a.ts", "one\n");
  write("gone.ts", "old\n");
  git("add", ".");
  git("commit", "-m", "Add the first file");
  write("a.ts", "two\n");
  write("new.ts", "fresh\n");
  unlinkSync(join(root, "gone.ts"));
  const every = await ws.commitChanges(40_000);
  expect(every).toMatchObject({ branch: "local", files: ["M a.ts", "D gone.ts", "A new.ts"] });
  for (const text of ["-one", "+two", "-old", "+fresh"]) expect(every.patch).toContain(text);
  git("add", "a.ts");
  write("a.ts", "three\n");
  const staged = await ws.commitChanges(40_000);
  expect(staged.files).toEqual(["M a.ts"]);
  expect(staged.patch).toContain("+two");
  expect(staged.patch).not.toContain("three");
  expect(await ws.recentSubjects()).toEqual(["Add the first file"]);
});

test("secrets files and binary contents never reach the patch, staged or not", async () => {
  write(".env", "TOKEN=hunter2\n");
  write("server.key", "hunter2\n");
  write("logo.bin", "a\0hunter2");
  write("a.ts", "ok\n");
  for (const stage of [false, true]) {
    if (stage) git("add", ".");
    const changes = await ws.commitChanges(40_000);
    expect(changes.skipped).toEqual([".env", "server.key"]);
    expect(changes.files).toEqual(["A a.ts", "A logo.bin (binary)"]);
    expect(changes.patch).toContain("+ok");
    expect(changes.patch).not.toContain("hunter2");
  }
  git("commit", "-m", "Add files");
  // A renamed secret is still one, whatever its new name is.
  git("mv", ".env", "notes.txt");
  expect(await ws.commitChanges(40_000)).toMatchObject({ files: [], patch: "", skipped: ["notes.txt"] });
  expect(await ws.recentSubjects()).toEqual(["Add files"]);
});

test("a secrets file moved without staging is not sent under its new name", async () => {
  write(".env", "TOKEN=hunter2\n");
  write("a.ts", "one\n");
  git("add", ".");
  git("commit", "-m", "Add files");
  write("a.ts", "two\n");
  renameSync(join(root, ".env"), join(root, "settings.txt"));
  // Git reports a deleted file and a new one. Any new file could be the one that moved.
  const moved = await ws.commitChanges(40_000);
  expect(moved.files).toEqual(["M a.ts"]);
  expect(moved.skipped).toEqual([".env", "settings.txt"]);
  expect(moved.patch).toContain("+two");
  expect(moved.patch).not.toContain("hunter2");
  // Told that the new file will be added, Git reports the move itself.
  git("add", "-N", "settings.txt");
  const intended = await ws.commitChanges(40_000);
  expect(intended.files).toEqual(["M a.ts"]);
  expect(intended.patch).not.toContain("hunter2");
});

test("counts the changed lines since the last commit, with new files and what is staged", async () => {
  write("a.ts", "one\ntwo\nthree\n");
  expect((await ws.git()).lines).toBeUndefined();
  git("add", ".");
  git("commit", "-m", "Add files");
  expect((await ws.git()).lines).toEqual({ added: 0, removed: 0 });
  write("a.ts", "one\n2\n");
  git("add", ".");
  write("new.ts", "first\nlast without a newline");
  write("empty.ts", "");
  write("logo.bin", "a\0b\n");
  expect((await ws.git()).lines).toMatchObject({
    added: 3, removed: 2, breakdown: { code: { added: 3, removed: 2 } },
  });
  write("new.ts", "first\n");
  expect((await ws.git()).lines).toMatchObject({ added: 2, removed: 2 });
  git("mv", "a.ts", "a.test.ts");
  write("a.test.ts", "one\ntwo\n3\n");
  write("README.md", "Example\n");
  write("bun.lock", "generated\n");
  write("search.mock.ts", "mock\n");
  expect((await ws.git()).lines).toEqual({
    added: 5, removed: 1,
    breakdown: {
      code: { added: 1, removed: 0 },
      tests: { added: 1, removed: 1 },
      docs: { added: 1, removed: 0 },
      generated: { added: 1, removed: 0 },
      mocks: { added: 1, removed: 0 },
    },
  });
});

test("files past the size limit are listed without being read", async () => {
  for (let i = 10; i < 30; i++) write(i + ".txt", "x".repeat(500) + "\n");
  const { files, patch } = await ws.commitChanges(1000);
  expect(files).toHaveLength(20);
  expect(patch).toContain("10.txt");
  expect(patch).not.toContain("29.txt");
});
