import { afterAll, beforeAll, expect, test } from "bun:test";
import { mkdirSync, mkdtempSync, realpathSync, rmSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sourceFiles } from "./sourceFiles";

let root: string;
let outside: string;
beforeAll(() => {
  root = realpathSync(mkdtempSync(join(tmpdir(), "wcb-source-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "wcb-outside-")));
  const files: Record<string, string | Uint8Array> = {
    "package.json": "{}",
    "src/main.ts": "export const one = 1;\n",
    "src/deep/leaf.ts": "",
    "src/image.bin": new Uint8Array([1, 0, 2]),
    "node_modules/left/index.d.ts": "export declare const left: string;\n",
    ".git/config": "[core]\n",
  };
  for (const [path, content] of Object.entries(files)) {
    mkdirSync(dirname(join(root, path)), { recursive: true });
    writeFileSync(join(root, path), content);
  }
  writeFileSync(join(outside, "secret.ts"), "export const secret = 1;\n");
  // Package managers link packages. A junction needs no privilege on Windows.
  symlinkSync(join(root, "node_modules/left"), join(root, "node_modules/linked"), "junction");
  symlinkSync(outside, join(root, "node_modules/escape"), "junction");
  symlinkSync(join(root, ".git"), join(root, "node_modules/history"), "junction");
  writeFileSync(join(root, "src/marked.ts"), "\uFEFFexport {};\n");
});
afterAll(() => {
  rmSync(root, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

test("reads text with a stamp that changes with the file", () => {
  const first = sourceFiles(root, { read: ["src/main.ts", "src/none.ts", "src/image.bin", "src"] });
  expect(first.files["src/main.ts"]?.text).toBe("export const one = 1;\n");
  expect(first.files["src/none.ts"]).toBeNull();
  expect(first.files["src/image.bin"]).toBeNull();
  expect(first.files["src"]).toBeNull();
  const stamp = first.files["src/main.ts"]!.stamp;
  expect(sourceFiles(root, { stat: ["src/main.ts", "src/none.ts"] }).stamps).toEqual({
    "src/main.ts": stamp,
    "src/none.ts": null,
  });
  writeFileSync(join(root, "src/main.ts"), "export const one = 11;\n");
  expect(sourceFiles(root, { stat: ["src/main.ts"] }).stamps["src/main.ts"]).not.toBe(stamp);
});

test("lists folders, node_modules included, and walks a tree without them", () => {
  const { folders } = sourceFiles(root, { list: ["", "node_modules", "missing"] });
  expect(folders[""]?.files).toEqual(["package.json"]);
  expect(folders[""]?.folders.sort()).toEqual([".git", "node_modules", "src"]);
  expect(folders["node_modules"]?.folders.sort()).toEqual(["left", "linked"]);
  expect(folders["missing"]).toBeNull();
  const tree = sourceFiles(root, { tree: [""] }).folders;
  expect(Object.keys(tree).sort()).toEqual(["", "src", "src/deep"]);
});

test("follows a link inside the root and nothing that leaves it", () => {
  const { files, folders, stamps } = sourceFiles(root, {
    read: [
      "node_modules/linked/index.d.ts",
      "node_modules/escape/secret.ts",
      "../" + outside.split(/[\\/]/).at(-1) + "/secret.ts",
      "src/../package.json",
      "src\\main.ts",
      outside.replaceAll("\\", "/") + "/secret.ts",
      ".git/config",
      // Other names Windows opens .git by, and a link that leads into it.
      "GIT~1/config",
      ".git::$INDEX_ALLOCATION/config",
      "node_modules/history/config",
    ],
    list: ["node_modules/escape", ".git", "..", "node_modules/history"],
    stat: ["node_modules/escape/secret.ts", ".GIT/config"],
  });
  expect(files["node_modules/linked/index.d.ts"]?.text).toContain("left");
  expect(Object.values(files).filter(Boolean)).toHaveLength(1);
  expect(Object.values(folders)).toEqual([null, null, null, null]);
  expect(Object.values(stamps)).toEqual([null, null]);
});

test("a byte order mark stays in the text, where the editor's own read has it", () => {
  expect(sourceFiles(root, { read: ["src/marked.ts"] }).files["src/marked.ts"]?.text).toBe(
    "\uFEFFexport {};\n",
  );
});

test("rejects a request that is not lists of paths", () => {
  expect(() => sourceFiles(root, { read: "src/main.ts" } as never)).toThrow("Invalid source request");
  expect(sourceFiles(root, { read: [7, null] as never }).files).toEqual({ 7: null, null: null });
});
