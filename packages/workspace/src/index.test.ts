import { afterEach, beforeEach, expect, spyOn, test } from "bun:test";
import * as fs from "node:fs";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Workspace } from ".";

let sandbox: string, root: string, ws: Workspace;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "workspace-"));
  root = join(sandbox, "root");
  mkdirSync(root);
  ws = new Workspace(root);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("a failed checkpoint write rolls back earlier replacements and removals", async () => {
  const original = "\uFEFFnew value\r\n";
  await ws.save("added.ts", original, null);
  await ws.save("changed.ts", original, null);
  await ws.save("already-restored.ts", "previous", null);
  const rows = [
    { path: "already-restored.ts", before: "previous", after: original, version: null },
    { path: "already-removed.ts", before: null, after: original, version: null },
    { path: "added.ts", before: null, after: original, version: null },
    { path: "changed.ts", before: "previous", after: original, version: null },
    { path: "invalid.ts", before: "bad\0text", after: null, version: null },
  ];
  expect(() => ws.restoreCheckpoint(rows, "before")).toThrow("Expected text");
  expect((await ws.read("already-restored.ts")).text).toBe("previous");
  expect(await Bun.file(join(root, "already-removed.ts")).exists()).toBeFalse();
  expect((await ws.read("added.ts")).text).toBe(original);
  expect((await ws.read("changed.ts")).text).toBe(original);
  expect(() => ws.restoreCheckpoint([{ ...rows[0], path: "../outside" }], "before")).toThrow(
    "Invalid workspace path",
  );
});

test("lists directories first and preserves UTF-8 BOM, whitespace and CRLF", async () => {
  const text = "\uFEFFhéllo 🎨\r\n";
  const created = await ws.save("src/a b.txt", text, null);
  await ws.save("a", "", null);
  expect(await ws.list()).toEqual([
    { name: "src", path: "src", directory: true },
    { name: "a", path: "a", directory: false },
  ]);
  expect(await ws.list("src")).toEqual([{ name: "a b.txt", path: "src/a b.txt", directory: false }]);
  expect(await ws.read("src/a b.txt")).toEqual({ text, ...created });
});

test("rejects stale, duplicate, deleted and racing saves", async () => {
  const { version } = await ws.save("file", "first", null);
  await expect(ws.save("file", "duplicate", null)).rejects.toThrow(/conflict/i);
  const saves = await Promise.allSettled(
    ["next", "other"].map((text) => ws.save("file", text, version)),
  );
  expect(saves.filter((s) => s.status === "fulfilled")).toHaveLength(1);
  const latest = await ws.read("file");
  writeFileSync(join(root, "file"), "disk");
  await expect(ws.save("file", "mine", latest.version)).rejects.toThrow(/conflict/i);
  expect((await ws.read("file")).text).toBe("disk");
  rmSync(join(root, "file"));
  await expect(ws.save("file", "mine", latest.version)).rejects.toThrow(/conflict/i);
});

test("blocks traversal, drive paths, alternate streams, metadata and junctions", async () => {
  writeFileSync(join(sandbox, "secret"), "outside");
  symlinkSync(sandbox, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  for (const path of [
    "../secret",
    "a/../secret",
    "..\\secret",
    "/secret",
    "C:foo",
    "a:b",
    join(sandbox, "secret"),
    ".Git/config",
    "link/secret",
  ]) {
    await expect(ws.read(path)).rejects.toThrow();
    await expect(ws.save(path, "bad", null)).rejects.toThrow();
    await expect(ws.diff(path)).rejects.toThrow();
  }
  await expect(ws.list("link")).rejects.toThrow();
  await expect(ws.save("link/new/file", "bad", null)).rejects.toThrow();
  expect(await ws.list()).toEqual([]);
  expect(await ws.search("outside")).toEqual([]);
  expect(readFileSync(join(sandbox, "secret"), "utf8")).toBe("outside");
});

test("refuses a dangling link and a workspace replaced by a junction", async () => {
  const outside = join(sandbox, "outside");
  const type = process.platform === "win32" ? "junction" : "dir";
  mkdirSync(outside);
  symlinkSync(outside, join(root, "broken"), type);
  rmSync(outside, { recursive: true });
  await expect(ws.save("broken", "bad", null)).rejects.toThrow();
  await expect(ws.save("broken/child", "bad", null)).rejects.toThrow();
  rmSync(root, { recursive: true });
  mkdirSync(outside);
  symlinkSync(outside, root, type);
  await expect(ws.list()).rejects.toThrow();
  await expect(ws.save("child", "bad", null)).rejects.toThrow();
  await expect(ws.git()).rejects.toThrow();
});

test("search is literal, case insensitive and skips binary, oversized and dependency files", async () => {
  writeFileSync(join(root, "binary"), "a.b\0");
  writeFileSync(join(root, "invalid"), Buffer.from([255]));
  const huge = "a.b" + "x".repeat(1024 * 1024);
  writeFileSync(join(root, "large"), huge);
  for (const path of ["binary", "invalid", "large"]) {
    await expect(ws.read(path)).rejects.toThrow();
    await expect(ws.diff(path)).rejects.toThrow();
  }
  await expect(ws.save("new", huge, null)).rejects.toThrow();
  await expect(ws.save("new", "a\0", null)).rejects.toThrow();
  await ws.save("node_modules/bin", "a.b", null);
  await ws.save("src/app", "axb\r\n A.B!\r\n", null);
  expect(await ws.search("a.b")).toEqual([{ path: "src/app", line: 2, text: " A.B!" }]);
  expect(await ws.search("")).toEqual([]);
  await ws.save("src/many", "match\n".repeat(300), null);
  expect(await ws.search("match")).toHaveLength(200);
  expect(await ws.git()).toEqual({ branch: "", changes: [] });
});

function git(...args: string[]) {
  const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
  const result = Bun.spawnSync(
    [
      "git",
      "-c",
      "user.name=Test",
      "-c",
      "user.email=test@example.invalid",
      "-c",
      "commit.gpgSign=false",
      "-c",
      "core.hooksPath=/dev/null",
      "-c",
      "core.autocrlf=false",
      ...args,
    ],
    { cwd: root, env },
  );
  if (result.exitCode) throw new Error(result.stderr.toString());
}

test("Git handles new branches, literal filenames, staged and unstaged edits, renames and deletions", async () => {
  git("init", "-b", "topic");
  const path = "src/[a] file.txt";
  await ws.save(path, "original\n", null);
  await ws.save("src/a file.txt", "unrelated\n", null);
  await ws.save("old", "old\n", null);
  expect((await ws.git()).branch).toBe("topic");
  expect(await ws.diff(path)).toContain("+original");
  git("add", ".");
  expect(await ws.diff(path)).toContain("+original");
  git("commit", "-m", "fixture");
  expect(await ws.diff(path)).toBe("");
  expect((await ws.git()).changes).toEqual([]);
  writeFileSync(join(root, path), "staged\n");
  git("add", ".");
  writeFileSync(join(root, path), "final\n");
  rmSync(join(root, "src/a file.txt"));
  git("mv", "old", "new name");
  await ws.save("-new", "brand new\n", null);
  const { changes } = await ws.git();
  expect(changes).toContainEqual({ path, status: "MM" });
  expect(changes).toContainEqual({ path: "new name", status: "R" });
  expect(changes).toContainEqual({ path: "-new", status: "??" });
  expect(changes).toContainEqual({ path: "src/a file.txt", status: "D" });
  const patch = await ws.diff(path);
  expect(patch).toContain("-original");
  expect(patch).toContain("+final");
  expect(patch).not.toContain("unrelated");
  expect(await ws.diff("src/a file.txt")).toContain("-unrelated");
  expect(await ws.diff("-new")).toContain("+brand new");
  const sub = new Workspace(join(root, "src"));
  expect((await sub.git()).changes.map((c) => c.path)).toEqual(["[a] file.txt", "a file.txt"]);
  await sub.save("fresh", "fresh\n", null);
  expect(await sub.diff("fresh")).toContain("+fresh");
  git("switch", "--detach");
  expect((await ws.git()).branch).toBe("(detached)");
});

test("a new file that does not fit on the disk is not left behind half written", async () => {
  const write = spyOn(fs, "writeFileSync").mockImplementationOnce((file, data) => {
    fs.appendFileSync(file, (data as Buffer).subarray(0, 3));
    throw Object.assign(Error("ENOSPC: no space left on device, write"), { code: "ENOSPC" });
  });
  try {
    await expect(ws.save("new.txt", "complete", null)).rejects.toThrow("ENOSPC");
  } finally {
    write.mockRestore();
  }
  expect(await ws.list()).toEqual([]);
  await ws.save("new.txt", "complete", null);
  expect((await ws.read("new.txt")).text).toBe("complete");
});
