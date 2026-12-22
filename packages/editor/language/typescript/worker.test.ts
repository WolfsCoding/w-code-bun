import { afterAll, beforeAll, expect, test } from "bun:test";
import ts from "typescript";
import {
  mkdirSync,
  mkdtempSync,
  readdirSync,
  readFileSync,
  realpathSync,
  rmSync,
  symlinkSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { sourceFiles } from "../../../workspace/sourceFiles";
import type { Calls, Request } from "./messages";

// The packed worker gets the compiler and its libraries from pack.ts and reads the workspace
// with blocking requests. Here the requests go straight to the host's reader.
const lib = dirname(Bun.resolveSync("typescript", import.meta.dir));
let requests = 0;
class LocalRequest {
  status = 0;
  responseText = "";
  open() {}
  setRequestHeader() {}
  send(body: string) {
    const [root, request] = JSON.parse(body);
    requests++;
    this.responseText = JSON.stringify(sourceFiles(root, request));
    this.status = 200;
  }
}
Object.assign(globalThis, {
  ts,
  standardLibraries: Object.fromEntries(
    readdirSync(lib)
      .filter((file) => /^lib\..*\.d\.ts$/.test(file))
      .map((file) => [file, readFileSync(join(lib, file), "utf8")]),
  ),
  XMLHttpRequest: LocalRequest,
  self: globalThis,
});
const { answer } = await import("./worker");

let dir: string;
let outside: string;
const files: Record<string, string> = {
  "tsconfig.json": JSON.stringify({
    compilerOptions: {
      strict: true,
      target: "ESNext",
      module: "ESNext",
      moduleResolution: "Bundler",
      types: ["bun"],
      noUnusedLocals: true,
    },
    include: ["src"],
  }),
  "node_modules/@types/bun/package.json": '{ "name": "@types/bun", "types": "index.d.ts" }',
  "node_modules/@types/bun/index.d.ts": "declare namespace Bun { const version: string; }\n",
  "node_modules/left/package.json": '{ "name": "left", "types": "index.d.ts" }',
  "node_modules/left/index.d.ts":
    "/** Pads text on the left. */\nexport function pad(text: string, width: number): string;\n",
  "src/main.ts":
    'import { pad } from "left";\nimport { helper } from "./util";\nBun.version.toUpperCase();\npad("a", 2);\nhelper(1);\nmissing();\n',
  "src/util.ts": "export function helper(n: number) {\n  return n * 2;\n}\n",
  "src/other.ts": "",
  "src/crlf.ts": 'import { helper } from "./util";\r\n\r\nhelper(3);\r\n',
  "src/fix.ts": "",
  "src/unused.ts": "",
  "loose/plain.js": "const sample = { total: 14 };\nsample.total.toUpperCase();\n",
};
beforeAll(() => {
  dir = realpathSync(mkdtempSync(join(tmpdir(), "wcb-language-")));
  outside = realpathSync(mkdtempSync(join(tmpdir(), "wcb-outside-")));
  for (const [path, text] of Object.entries(files)) {
    mkdirSync(dirname(join(dir, path)), { recursive: true });
    writeFileSync(join(dir, path), text);
  }
  writeFileSync(join(outside, "secret.ts"), "export const secret = 1;\n");
});
afterAll(() => {
  rmSync(dir, { recursive: true, force: true });
  rmSync(outside, { recursive: true, force: true });
});

let id = 0;
const open = new Map<string, string>();
/** Asks the worker about a file of the fixture, with `text` as its unsaved content. */
function ask<K extends keyof Calls>(
  kind: K,
  path: string,
  call: Calls[K]["call"],
  text = files[path],
  extra: Partial<Request> = {},
) {
  const root = dir.replaceAll("\\", "/");
  const changes: Request["changes"] = open.get(path) === text ? [] : [[root + "/" + path, text]];
  open.set(path, text);
  const request = {
    kind,
    ...call,
    id: ++id,
    path: root + "/" + path,
    workspace: {
      root,
      hostRoot: dir,
      caseSensitive: process.platform === "linux",
      files: { url: "local", headers: {} },
    },
    changes,
    format: { tabSize: 2, spaces: true },
    ...extra,
  } as Request;
  return answer(request).result as Calls[K]["result"] | undefined;
}
const at = (path: string, needle: string, text = files[path]) => text.indexOf(needle);

test("a project's tsconfig, installed types and unopened files count", () => {
  const problems = ask("check", "src/main.ts", {})!;
  expect(problems.map((p) => [p.code, p.message])).toEqual([
    ["ts(2304)", "Cannot find name 'missing'."],
  ]);
  // Folder listings answer the probes for files that are not there.
  expect(requests).toBeLessThan(40);
});

test("an import that resolves nowhere is a problem", () => {
  const text = 'import { nothing } from "nowhere";\nnothing();\n';
  expect(ask("check", "src/broken.ts", {}, text)!.map((p) => p.code)).toEqual(["ts(2307)"]);
});

test("unused code is marked and JavaScript is only checked on request", () => {
  const idle = "const idle = 1;\nexport {};\n";
  // The fixture's tsconfig makes it an error. A file outside every tsconfig only gets the hint.
  expect(ask("check", "src/unused.ts", {}, idle)).toMatchObject([
    { code: "ts(6133)", severity: "error", unused: true },
  ]);
  expect(ask("check", "loose/unused.ts", {}, idle)).toMatchObject([
    { code: "ts(6133)", severity: "hint", unused: true },
  ]);
  expect(ask("check", "loose/plain.js", {})).toEqual([]);
  const checked = "// @ts-check\n" + files["loose/plain.js"];
  expect(ask("check", "loose/plain.js", {}, checked)!.map((p) => p.code)).toEqual(["ts(2339)"]);
});

test("completions rank what was typed and import what they need", () => {
  const text = "hel";
  const list = ask("complete", "src/other.ts", { position: 3 }, text)!;
  const item = list.items.find((item) => item.label === "helper")!;
  expect(item).toMatchObject({ kind: "function", detail: "./util" });
  const detail = ask("resolve", "src/other.ts", { position: 3, data: item.data }, text)!;
  expect(detail.signature).toContain("function helper(n: number): number");
  expect(detail.edits).toEqual([{ start: 0, end: 0, text: 'import { helper } from "./util";\n\n' }]);
  const members = ask("complete", "src/main.ts", {
    position: at("src/main.ts", "toUpperCase"),
    trigger: ".",
  })!;
  expect(members.items.map((item) => item.label)).toContain("toUpperCase");
  const others = members.items.filter((item) => item.kind !== "method" && item.kind !== "property");
  // A member with a symbol for a name replaces the dot, so the dot is part of what it matches.
  expect(others.map(({ label, insert, filter }) => ({ label, insert, filter }))).toEqual([
    { label: "Symbol", insert: "[Symbol]", filter: ".Symbol" },
  ]);
});

test("hover, signature help and go to definition read other files", () => {
  const call = at("src/main.ts", 'pad("a"');
  const hover = ask("hover", "src/main.ts", { position: call + 1 })!;
  expect(hover.signature).toContain("pad(text: string, width: number): string");
  expect(hover.documentation).toBe("Pads text on the left.");
  const help = ask("signature", "src/main.ts", { position: call + 9 })!;
  expect(help.parameter).toBe(1);
  const [signature] = help.signatures;
  expect(signature.label.slice(signature.parameters[1].start, signature.parameters[1].end)).toBe(
    "width: number",
  );
  const [target] = ask("definition", "src/main.ts", { position: at("src/main.ts", "helper(1)") })!;
  expect(target).toMatchObject({ line: 1, column: 17, length: 6 });
  expect(target.path).toEndWith("/src/util.ts");
  const [library] = ask("definition", "src/main.ts", { position: at("src/main.ts", "toUpperCase") })!;
  expect(library.path).toBeNull();
});

test("rename lists every file and the text each edit replaces", () => {
  const position = at("src/util.ts", "helper");
  expect(ask("renameAt", "src/util.ts", { position })).toMatchObject({ name: "helper" });
  const edits = ask("rename", "src/util.ts", { position, name: "double" })!;
  expect(edits.map((file) => file.path.slice(dir.length + 1)).sort()).toEqual([
    "src/crlf.ts",
    "src/main.ts",
    "src/util.ts",
  ]);
  expect(edits.flatMap((file) => file.edits).every((e) => e.expect === "helper")).toBe(true);
  // Offsets count a line break as one character, also in a file that writes two.
  const crlf = edits.find((file) => file.path.endsWith("crlf.ts"))!;
  expect(crlf.edits.map((e) => [e.start, e.end])).toEqual([
    [9, 15],
    [34, 40],
  ]);
  // Renaming an imported name where it is used keeps the name it was exported with.
  const use = files["src/main.ts"].indexOf("helper(1)");
  const local = ask("rename", "src/main.ts", { position: use, name: "double" })!;
  expect(local.map((file) => file.path.slice(dir.length + 1))).toEqual(["src/main.ts"]);
  expect(local[0].edits.map((e) => e.text)).toEqual(["helper as double", "double"]);
  expect(ask("renameAt", "src/main.ts", { position: at("src/main.ts", "toUpperCase") })).toBeUndefined();
});

test("format and quick fixes return edits of the file", () => {
  const messy = "function  a( ){\nreturn 1\n}\n";
  const edits = ask("format", "src/messy.ts", {}, messy)!;
  let text = messy;
  for (const e of edits.toSorted((a, b) => b.start - a.start))
    text = text.slice(0, e.start) + e.text + text.slice(e.end);
  expect(text).toBe("function a() {\n  return 1\n}\n");
  const source = "helper(2);\n";
  const fixes = ask("fixes", "src/fix.ts", { start: 0, end: 6 }, source)!;
  expect(fixes.find((fix) => fix.title.includes("import"))?.edits[0].text).toContain(
    'import { helper } from "./util"',
  );
});

test("a file created on disk resolves after a refresh", () => {
  const text = 'import { added } from "./added";\nadded();\n';
  expect(ask("check", "src/late.ts", {}, text)!.map((p) => p.code)).toEqual(["ts(2307)"]);
  writeFileSync(join(dir, "src/added.ts"), "export function added() {}\n");
  expect(ask("check", "src/late.ts", {}, text, { refresh: true })).toEqual([]);
  writeFileSync(join(dir, "src/added.ts"), "export function renamed() {}\n");
  expect(ask("check", "src/late.ts", {}, text, { refresh: true })!.map((p) => p.code)).toEqual([
    "ts(2305)",
  ]);
});

test("without the workspace's files only open files exist and missing imports are not reported", () => {
  const root = "/workspace";
  const offline = (path: string, text: string | undefined, changes: Request["changes"]) =>
    answer({
      kind: "check",
      id: ++id,
      path: root + path,
      workspace: { root, hostRoot: "", caseSensitive: true },
      changes: text === undefined ? changes : [[root + path, text], ...changes],
      format: { tabSize: 2, spaces: true },
    }).result as Calls["check"]["result"];
  const main =
    'import { Project } from "./project";\nimport x from "unopened";\nexport const p: Project = { name: 1 };\nexport const y = x;\n';
  expect(offline("/src/main.ts", main, [])).toEqual([]);
  const project = "export interface Project { name: string }\n";
  expect(
    offline("/src/main.ts", undefined, [[root + "/src/project.ts", project]]).map((p) => p.code),
  ).toEqual(["ts(2322)"]);
});

test("a workspace the client gave up keeps none of its open files", () => {
  const root = "/gone";
  const check = (extra: { changes?: Request["changes"]; forget?: string[] }) =>
    answer({
      kind: "check",
      id: ++id,
      path: root + "/a.ts",
      workspace: { root, hostRoot: "", caseSensitive: true },
      changes: [],
      format: { tabSize: 2, spaces: true },
      ...extra,
    }).result as Calls["check"]["result"] | undefined;
  const changes: Request["changes"] = [[root + "/a.ts", "export const a: number = 'x';\n"]];
  expect(check({ changes })).toHaveLength(1);
  expect(check({})).toHaveLength(1);
  expect(check({ forget: [root] })).toBeUndefined();
  expect(check({ changes })).toHaveLength(1);
});

test("the host serves links inside the workspace and nothing outside it", () => {
  mkdirSync(join(dir, "packages/real"), { recursive: true });
  writeFileSync(join(dir, "packages/real/index.d.ts"), "export const real: 1;\n");
  symlinkSync(join(dir, "packages/real"), join(dir, "node_modules/real"), "junction");
  symlinkSync(outside, join(dir, "node_modules/escape"), "junction");
  const reply = sourceFiles(dir, {
    read: ["node_modules/real/index.d.ts", "node_modules/escape/secret.ts", "../x", "src/nope.ts"],
    list: ["node_modules", "node_modules/escape"],
    stat: ["src", "src/util.ts", "gone"],
    tree: [""],
  });
  expect(reply.files["node_modules/real/index.d.ts"]?.text).toBe("export const real: 1;\n");
  expect(reply.files["node_modules/escape/secret.ts"]).toBeNull();
  expect(reply.files["../x"]).toBeNull();
  expect(reply.files["src/nope.ts"]).toBeNull();
  expect(reply.folders["node_modules"]!.folders.sort()).toEqual(["@types", "left", "real"]);
  expect(reply.folders["node_modules/escape"]).toBeNull();
  expect(reply.stamps["src/util.ts"]).toBeString();
  expect(reply.stamps["gone"]).toBeNull();
  expect(Object.keys(reply.folders)).toContain("src");
  expect(Object.keys(reply.folders)).not.toContain("node_modules/left");
});
