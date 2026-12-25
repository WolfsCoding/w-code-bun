import { expect, test } from "bun:test";
import { defaultNesting, nestingRules } from "../../../packages/preferences/nesting";
import type { FileGroups } from "../../../packages/preferences/fileGroups";
import { arrange, groupPath, iconName } from "./arrange";

const entries = (dir: string, names: string[]) =>
  names.map((name) => ({
    name: name.replace("/", ""),
    path: dir + name.replace("/", ""),
    directory: name.endsWith("/"),
  }));
function rows(dir: string, names: string[], groups: FileGroups = {}, rules = defaultNesting) {
  const { children, placed } = arrange(dir, entries(dir, names), { rules: nestingRules(rules), groups });
  const files = [...placed].flatMap(([path, row]) => (row.kind === "file" ? [[path, row.path]] : []));
  return { tree: Object.fromEntries(children), files: Object.fromEntries(files) };
}
const config = groupPath("", "Config");

test("files nest the way VS Code nests them, in one level", () => {
  const { tree, files } = rows("", [
    "src/",
    "app.js",
    "app.js.map",
    "app.ts",
    "bun.lock",
    "package.json",
  ]);
  expect(tree).toEqual({
    "": ["src/", "app.ts/", "package.json/"],
    "app.ts/": ["app.ts/app.js", "app.ts/app.js.map"],
    "package.json/": ["package.json/bun.lock"],
  });
  expect(files).toEqual({
    "app.ts/": "app.ts",
    "app.ts/app.js": "app.js",
    "app.ts/app.js.map": "app.js.map",
    "package.json/": "package.json",
    "package.json/bun.lock": "bun.lock",
  });
});

test("patterns can use the parent's name and files that nest under each other stay put", () => {
  expect(rows("", ["a.db", "a.db-wal", "b"], {}, "*.db: ${basename}.${extname}-*").tree).toEqual({
    "": ["a.db/", "b"],
    "a.db/": ["a.db/a.db-wal"],
  });
  expect(rows("", ["a", "b", "c"], {}, "a: b\nb: a\nnonsense\n: c").tree).toEqual({
    "": ["a", "b", "c"],
  });
  expect(rows("", ["app.js", "app.ts"], {}, "").tree).toEqual({ "": ["app.js", "app.ts"] });
});

test("a folder with nothing but one nest shows its files side by side", () => {
  expect(rows("src/", ["app.js", "app.ts"])).toEqual({
    tree: { "src/": ["src/app.js", "src/app.ts"] },
    files: {},
  });
});

test("a group holds its files in every folder, with what nests under them", () => {
  const groups = { Config: ["package.json", "tsconfig.json", "web/package.json", "missing.json"] };
  expect(rows("", ["web/", "a", "bun.lock", "package.json", "tsconfig.json"], groups)).toEqual({
    tree: {
      "": ["web/", "a", config],
      [config]: [config + "package.json/", config + "tsconfig.json"],
      [config + "package.json/"]: [config + "package.json/bun.lock"],
    },
    files: {
      [config + "package.json/"]: "package.json",
      [config + "package.json/bun.lock"]: "bun.lock",
      [config + "tsconfig.json"]: "tsconfig.json",
    },
  });
  const web = groupPath("web/", "Config");
  expect(rows("web/", ["index.html", "package.json"], groups).tree).toEqual({
    "web/": [web, "web/index.html"],
    [web]: [web + "package.json"],
  });
  expect(rows("", ["index.html"], groups).tree).toEqual({ "": ["index.html"] });
});

test("a grouped file leaves the file it nests under", () => {
  const locks = groupPath("", "Locks");
  expect(rows("", ["a", "bun.lock", "package.json"], { Locks: ["bun.lock"] }).tree).toEqual({
    "": ["a", locks, "package.json"],
    [locks]: [locks + "bun.lock"],
  });
});

test("folders come first, then files and groups in natural order", () => {
  const names = ["src/", "src.ts", "a10", "a2", "b", "c", "z"];
  const { tree } = rows("", names, { src: ["b"], a3: ["c"] });
  const [a3, src] = [groupPath("", "a3"), groupPath("", "src")];
  expect(tree[""]).toEqual(["src/", "a2", a3, "a10", src, "src.ts", "z"]);
});

test("a group takes a file icon only when its name has an ending", () => {
  const icon = (name: string) => iconName({ kind: "group", name, folder: "" });
  expect(["app.ts", ".gitignore", "Config", "Makefile", "etc. files", "a."].map(icon)).toEqual([
    ...["app.ts", ".gitignore"],
    ...[undefined, undefined, undefined, undefined],
  ]);
});
