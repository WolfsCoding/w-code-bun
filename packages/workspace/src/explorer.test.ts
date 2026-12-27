import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { MAX_EXPLORER_FOLDERS } from "@w-code/contracts";
import { Workspace } from ".";

let sandbox: string, root: string, ws: Workspace;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "explorer-"));
  root = join(sandbox, "repo");
  mkdirSync(root);
  ws = new Workspace(root);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("expanded folders refresh together without sharing results with the next refresh", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  const rules = await ws.save(".gitignore", "first/*.ts\n", null);
  await ws.save("first/main.ts", "", null);
  await ws.save("second/main.ts", "", null);
  const ignored = async () =>
    (await Promise.all([ws.explore("first"), ws.explore("second")])).map((rows) => !!rows[0].ignored);
  expect(await ignored()).toEqual([true, false]);
  await ws.save(".gitignore", "second/*.ts\n", rules.version);
  expect(await ignored()).toEqual([false, true]);
});

test("a folder batch keeps errors local and checks current ignore rules and workspace boundaries", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  const rules = await ws.save(".gitignore", "*.log\n", null);
  await ws.save("src/a.log", "", null);
  mkdirSync(join(root, "empty"));
  symlinkSync(sandbox, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  const log = { path: "src/a.log", name: "a.log", directory: false };
  const error = { error: expect.any(String) };
  expect(await ws.exploreMany(["gone", "src", "../", "empty", "escape"])).toEqual([
    error,
    [{ ...log, ignored: true }],
    error,
    [],
    error,
  ]);
  await ws.save(".gitignore", "", rules.version);
  expect(await ws.exploreMany(["empty", "src"])).toEqual([[], [log]]);
  await expect(ws.exploreMany(Array(MAX_EXPLORER_FOLDERS + 1).fill("src"))).rejects.toThrow();
});

test("rename moves subtrees without replacing existing entries, deletion takes the whole folder", async () => {
  await ws.changeEntry({ kind: "mkdir", path: "src" });
  await ws.save("src/a.txt", "source", null);
  await ws.save("b.txt", "other", null);
  await expect(
    ws.changeEntry({ kind: "rename", path: "src/a.txt", directory: false, to: "b.txt" }),
  ).rejects.toThrow("exists");
  expect((await ws.read("b.txt")).text).toBe("other");
  await ws.changeEntry({ kind: "rename", path: "src", directory: true, to: "lib" });
  expect((await ws.read("lib/a.txt")).text).toBe("source");
  await expect(ws.changeEntry({ kind: "delete", path: "lib/a.txt", directory: true })).rejects.toThrow();
  await expect(ws.changeEntry({ kind: "delete", path: "lib", directory: false })).rejects.toThrow();
  await ws.save("lib/deep/.hidden", "", null);
  await ws.changeEntry({ kind: "delete", path: "lib", directory: true });
  expect(await ws.list()).toEqual([{ path: "b.txt", name: "b.txt", directory: false }]);
});

test("a failed change says what went wrong without the system's error", async () => {
  await ws.changeEntry({ kind: "create", path: "new/a.txt" });
  await ws.save("b.txt", "kept", null);
  const failure = (op: Parameters<typeof ws.changeEntry>[0]) =>
    ws.changeEntry(op).then(
      () => "",
      (error) => error.message,
    );
  const rename = { kind: "rename", path: "b.txt", directory: false } as const;
  expect(await failure({ kind: "create", path: "b.txt" })).toBe(
    "Could not create b.txt. It already exists.",
  );
  expect((await ws.read("b.txt")).text).toBe("kept");
  expect(await failure({ kind: "mkdir", path: "new" })).toBe("Could not create new. It already exists.");
  expect(await failure({ kind: "mkdir", path: "none/x" })).toBe(
    "Could not create none/x. The folder to put it in does not exist.",
  );
  expect(await failure({ ...rename, to: "none/x" })).toBe(
    "Could not rename b.txt. The folder to put it in does not exist.",
  );
  expect(await failure({ ...rename, to: "new/a.txt" })).toBe(
    "Could not rename b.txt. new/a.txt already exists.",
  );
  expect(await failure({ ...rename, to: "x".repeat(300) })).toBe(
    "Could not rename b.txt. The name is too long or has characters that are not allowed.",
  );
  expect(await failure({ kind: "delete", path: "gone", directory: false })).toBe(
    "Could not delete gone. It changed on disk. Refresh and try again.",
  );
});

test("deleting a folder removes links in it and keeps what they point at", async () => {
  const outside = join(sandbox, "outside");
  mkdirSync(outside);
  writeFileSync(join(outside, "kept.txt"), "kept");
  await ws.save("lib/a.txt", "", null);
  symlinkSync(outside, join(root, "lib/link"), process.platform === "win32" ? "junction" : "dir");
  await ws.changeEntry({ kind: "delete", path: "lib", directory: true });
  expect(existsSync(join(root, "lib"))).toBeFalse();
  expect(existsSync(join(outside, "kept.txt"))).toBeTrue();
});

test("rejects workspace root, traversal, junctions, streams and metadata on both sides", async () => {
  symlinkSync(sandbox, join(root, "escape"), process.platform === "win32" ? "junction" : "dir");
  await ws.save("file", "original", null);
  writeFileSync(join(sandbox, "outside"), "outside");
  for (const path of [
    "",
    "..",
    "../outside",
    "escape",
    "escape/outside",
    "dir/../x",
    ".git",
    ".GiT/config",
    "C:temp",
    "/absolute",
    "a\\b",
    "file:stream",
  ]) {
    expect(() => ws.existingEntry(path)).toThrow();
    await expect(ws.changeEntry({ kind: "mkdir", path })).rejects.toThrow();
    await expect(ws.changeEntry({ kind: "delete", path, directory: false })).rejects.toThrow();
    await expect(
      ws.changeEntry({ kind: "rename", path: "file", to: path, directory: false }),
    ).rejects.toThrow();
    await expect(
      ws.changeEntry({ kind: "rename", path, to: "new", directory: false }),
    ).rejects.toThrow();
  }
  expect(existsSync(join(sandbox, "outside"))).toBeTrue();
  expect((await ws.read("file")).text).toBe("original");
  expect((await ws.findPaths("outside")).entries).toBeEmpty();
});

test("path search leaves out hidden files and everything in hidden folders on request", async () => {
  await ws.save(".notes", "", null);
  await ws.save(".config/notes.txt", "", null);
  await ws.save("docs/notes.txt", "", null);
  const found = async (showHidden?: boolean) =>
    (await ws.findPaths("notes", showHidden)).entries.map((e) => e.path).sort();
  expect(await found()).toEqual([".config/notes.txt", ".notes", "docs/notes.txt"]);
  expect(await found(false)).toEqual(["docs/notes.txt"]);
});

test("path search respects Git ignores with bracketed paths, caps results and skips generated folders", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  await ws.save(".gitignore", "cache/\n*.temp\n", null);
  await ws.save("cache/notes.txt", "", null);
  await ws.save("docs/[folder]/notes.temp", "", null);
  await ws.save("docs/[folder]/My Notes.md", "", null);
  await ws.save("node_modules/notes.js", "", null);
  expect((await ws.explore("docs/[folder]")).find((e) => e.name === "notes.temp")?.ignored).toBeTrue();
  expect((await ws.findPaths("nOtes")).entries.map((e) => e.path)).toEqual([
    "docs/[folder]/My Notes.md",
  ]);
  // Git tracks this one, so the rule that matches it has no effect.
  await ws.save("logs/kept/notes.temp", "", null);
  expect(Bun.spawnSync(["git", "add", "-f", "logs"], { cwd: root }).exitCode).toBe(0);
  await ws.save(".gitignore", "cache/\n*.temp\nlogs/\n", (await ws.read(".gitignore")).version);
  expect((await ws.findPaths("notes.temp")).entries.map((e) => e.path)).toEqual([
    "logs/kept/notes.temp",
  ]);
  for (let i = 0; i < 201; i++) writeFileSync(join(root, "item" + i), "");
  const result = await ws.findPaths("item");
  expect(result.entries).toHaveLength(200);
  expect(result.truncated).toBeTrue();
});
