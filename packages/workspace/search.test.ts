import { beforeEach, afterEach, expect, test } from "bun:test";
import { mkdtempSync, rmSync, writeFileSync, symlinkSync } from "node:fs";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { Workspace } from "./index";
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
