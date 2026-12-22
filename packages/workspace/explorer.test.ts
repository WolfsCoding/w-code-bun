import { afterEach, beforeEach, expect, test } from "bun:test";
import { mkdtempSync, mkdirSync, symlinkSync, rmSync, existsSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Workspace } from "./index";

let sandbox: string, root: string, ws: Workspace;
beforeEach(() => {
  sandbox = mkdtempSync(join(tmpdir(), "explorer-"));
  root = join(sandbox, "repo");
  mkdirSync(root);
  ws = new Workspace(root);
});
afterEach(() => rmSync(sandbox, { recursive: true, force: true }));

test("rename moves subtrees without replacing existing entries, deletion is nonrecursive", async () => {
  await ws.changeEntry({ kind: "mkdir", path: "src" });
  await ws.save("src/a.txt", "source", null);
  await ws.save("b.txt", "other", null);
  await expect(
    ws.changeEntry({ kind: "rename", path: "src/a.txt", directory: false, to: "b.txt" }),
  ).rejects.toThrow("exists");
  expect((await ws.read("b.txt")).text).toBe("other");
  await ws.changeEntry({ kind: "rename", path: "src", directory: true, to: "lib" });
  expect((await ws.read("lib/a.txt")).text).toBe("source");
  await expect(ws.changeEntry({ kind: "delete", path: "lib", directory: true })).rejects.toThrow();
  await expect(ws.changeEntry({ kind: "delete", path: "lib/a.txt", directory: true })).rejects.toThrow();
  await ws.changeEntry({ kind: "delete", path: "lib/a.txt", directory: false });
  await ws.changeEntry({ kind: "delete", path: "lib", directory: true });
  expect(await ws.list()).toEqual([{ path: "b.txt", name: "b.txt", directory: false }]);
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
  for (let i = 0; i < 201; i++) writeFileSync(join(root, "item" + i), "");
  const result = await ws.findPaths("item");
  expect(result.entries).toHaveLength(200);
  expect(result.truncated).toBeTrue();
});
