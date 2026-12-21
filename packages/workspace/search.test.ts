import { beforeEach, afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Workspace } from "./index";
import { withBufferMatches } from "./searchText";
import { replaceMatches } from "../../apps/workbench/searchReplace";
import type { call } from "../../apps/workbench/api";

let root: string, ws: Workspace;
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "wcb-search-"));
  ws = new Workspace(root);
});
afterEach(() => rmSync(root, { recursive: true, force: true }));
const write = (path: string, text = "orbit") => ws.save(path, text, null);
const request = ((method: "read" | "save", path: string, text: string, version: string) =>
  method === "read" ? ws.read(path) : ws.save(path, text, version)) as typeof call;

test("groups occurrences, keeps whitespace, respects Unicode boundaries and rejects invalid input", async () => {
  await write("src/a.ts", "🌙 orbit Orbit\r\nörbit sorbit orbit_ orbit٣\r\n orbit \r\n");
  const { groups } = await ws.searchContents({ query: "orbit", wholeWord: true });
  expect(groups[0].lines.map((l) => l.line)).toEqual([1, 3]);
  expect(groups[0].lines[0].occurrences.map((o) => o.start)).toEqual([3, 9]);
  expect(
    (await ws.searchContents({ query: " Orbit", caseSensitive: true })).groups[0].lines,
  ).toHaveLength(1);
  expect((await ws.searchContents({ query: "  " })).groups).toHaveLength(0);
  await expect(ws.searchContents({ query: "(", useRegex: true })).rejects.toThrow(
    "Invalid regular expression",
  );
  await expect(ws.searchContents({ query: "x".repeat(257) })).rejects.toThrow("256");
  await expect(ws.searchContents({ query: "a)|(b", useRegex: true, wholeWord: true })).rejects.toThrow(
    "Invalid regular expression",
  );
});

test("nested ignores, negation, folder and glob filters and explicit scope stay in the checkout", async () => {
  await write(".gitignore", "*.log\ncache/\n");
  await write(".ignore", "!keep.log\nother.ts\n");
  await write("src/.ignore", "!other.ts\n*.tsx\n");
  for (const path of [
    "src/test.log",
    "src/keep.log",
    "src/other.ts",
    "src/ignore.tsx",
    "cache/a.ts",
    "other.ts",
    "app.ts",
    "dist/app.js",
  ])
    await write(path);
  const names = async (options = {}) =>
    (await ws.searchContents({ query: "orbit", ...options })).groups.map((g) => g.path);
  expect(await names()).toEqual(["src/keep.log", "src/other.ts", "app.ts"]);
  expect(await names({ include: "src", exclude: "*.log" })).toEqual(["src/other.ts"]);
  expect(await names({ include: "./src/**/*.{ts,tsx}, ./app.ts", useIgnore: false })).toEqual([
    "src/ignore.tsx",
    "src/other.ts",
    "app.ts",
  ]);
  expect(await names({ paths: ["src/keep.log", "../app.ts"] })).toEqual(["src/keep.log"]);
  expect(await names({ paths: [] })).toEqual([]);
  symlinkSync(root, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  expect(await names({ useIgnore: false, include: "link" })).toEqual([]);
});

test("honors git info excludes; .ignore may explicitly reinclude them", async () => {
  expect(Bun.spawnSync(["git", "init", "-q"], { cwd: root }).exitCode).toBe(0);
  writeFileSync(join(root, ".git/info/exclude"), "secret.txt\n");
  await write("secret.txt");
  expect((await ws.searchContents({ query: "orbit" })).groups).toHaveLength(0);
  await write(".ignore", "!secret.txt\n");
  expect((await ws.searchContents({ query: "orbit" })).groups).toHaveLength(1);
});

test("only eligible workspace files can contribute unsaved hits; stale disk hits are suppressed", async () => {
  await write(".gitignore", "ignored/\n");
  await write("src/.ignore", "private.ts\n");
  const paths = [
    "src/open.ts",
    "src/private.ts",
    "ignored/file.ts",
    "src/test.ts",
    "src/note.txt",
    "other.ts",
  ];
  for (const path of paths) await write(path, "old disk hit");
  symlinkSync(root, join(root, "link"), process.platform === "win32" ? "junction" : "dir");
  const bufferPaths = [...paths, "../outside.ts", "link/src/open.ts", ".git/config", "missing.ts"];
  const buffers = Object.fromEntries(
    bufferPaths.map((path) => [path, { text: "new\r\n🌙 Draft-42", saved: "old disk hit" }]),
  );
  const options = {
    query: "draft-(\\d+)",
    useRegex: true,
    replace: "entry-$1",
    include: "*.ts",
    exclude: "test.ts",
    paths: bufferPaths.filter((path) => path !== "other.ts"),
    bufferPaths,
  };
  const disk = await ws.searchContents(options);
  expect(disk.bufferPaths).toEqual(["src/open.ts"]);
  expect(disk.groups).toHaveLength(0);
  const { groups } = withBufferMatches(disk, options, buffers);
  expect(groups).toHaveLength(1);
  expect(groups[0].version).toBeNull();
  expect(groups[0].lines[0].line).toBe(2);
  expect(groups[0].lines[0].occurrences[0]).toMatchObject({
    column: 4,
    length: 8,
    replacement: "entry-42",
  });
  const old = { ...options, query: "old disk hit" };
  expect(withBufferMatches(await ws.searchContents(old), old, buffers).groups).toHaveLength(0);
  expect((await ws.searchContents({ ...options, useIgnore: false })).bufferPaths?.sort()).toEqual([
    "ignored/file.ts",
    "src/open.ts",
    "src/private.ts",
  ]);
  await expect(replaceMatches(groups, () => false, request)).rejects.toThrow("Unsaved");
  expect((await ws.read("src/open.ts")).text).toBe("old disk hit");
});

test("overflowing disk search still resolves late dirty paths and enforces a combined cap", async () => {
  for (let i = 0; i < 6; i++) await write(i + ".txt", "orbit\n".repeat(100));
  await write("z.txt", "disk");
  const options = { query: "orbit", bufferPaths: ["z.txt"] };
  const disk = await ws.searchContents(options);
  const merged = withBufferMatches(disk, options, { "z.txt": { text: "orbit", saved: "disk" } });
  expect(merged.truncated).toBeTrue();
  expect(merged.groups[0].path).toBe("z.txt");
  expect(merged.groups.flatMap((g) => g.lines)).toHaveLength(500);
  expect(disk.groups.flatMap((g) => g.lines)).toHaveLength(500);
});

test("limits to 100 lines per file and 500 total, indicates truncation and supports cancellation", async () => {
  for (let i = 0; i < 6; i++) await write(i + ".txt", "orbit\n".repeat(101));
  const result = await ws.searchContents({ query: "orbit" });
  expect(result.truncated).toBeTrue();
  expect(result.groups.map((g) => g.lines.length)).toEqual([100, 100, 100, 100, 100]);
  await expect(ws.searchContents({ query: "orbit" }, AbortSignal.abort())).rejects.toThrow();
});

test("preview and replace use the same captures and preserve CRLF, case, BOM and distant offsets", async () => {
  await write("a", "\ufeff" + " ".repeat(600) + "Orbit-2 ORBIT-3\r\norbit-4\r\n");
  const { groups } = await ws.searchContents({
    query: "orbit-(\\d)",
    useRegex: true,
    replace: "atlas-$1",
    preserveCase: true,
  });
  expect(groups[0].lines[0].text).toContain("Orbit-2");
  expect(groups[0].lines[0].occurrences[0]).toMatchObject({ column: 602, length: 7 });
  await replaceMatches(groups, () => false, request);
  expect((await ws.read("a")).text).toBe("\ufeff" + " ".repeat(600) + "Atlas-2 ATLAS-3\r\natlas-4\r\n");
  const multiline = await ws.searchContents({ query: "ATLAS-3\natlas-4", replace: "" });
  expect(multiline.groups[0].lines[0].occurrences[0]).toMatchObject({ column: 610, length: 15 });
  await replaceMatches(multiline.groups, () => false, request);
  expect((await ws.read("a")).text.endsWith("Atlas-2 \r\n")).toBeTrue();
});

test("preflights all dirty buffers and changed versions before any write", async () => {
  await write("a");
  await write("b");
  const { groups } = await ws.searchContents({ query: "orbit", replace: "atlas" });
  await expect(replaceMatches(groups, (path) => path === "b", request)).rejects.toThrow("Unsaved");
  writeFileSync(join(root, "b"), "external");
  await expect(replaceMatches(groups, () => false, request)).rejects.toThrow("changed on disk");
  expect((await ws.read("a")).text).toBe("orbit");
  expect((await ws.read("b")).text).toBe("external");
});

test("a conflict during save stops the batch and reports earlier writes", async () => {
  await write("a");
  await write("b");
  await write("c");
  const { groups } = await ws.searchContents({ query: "orbit", replace: "atlas" });
  const race = ((method: "read" | "save", path: string, text: string, version: string) => {
    if (method === "read") return ws.read(path);
    if (path === "b") writeFileSync(join(root, path), "external");
    return ws.save(path, text, version);
  }) as typeof call;
  await expect(replaceMatches(groups, () => false, race)).rejects.toThrow("Updated 1 file");
  expect((await ws.read("a")).text).toBe("atlas");
  expect((await ws.read("b")).text).toBe("external");
  expect((await ws.read("c")).text).toBe("orbit");
});
