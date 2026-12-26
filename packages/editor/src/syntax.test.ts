import { expect, test } from "bun:test";
import { registerLanguage } from "./languages";
import { lineStarts } from "./model";
import { parsers } from "./parsers";
import { openingSyntax, syntax } from "./syntax";

const color = (text: string, path: string) => syntax(text, path, lineStarts(text));

test("first-screen colors give way to the complete file and are reused only for unchanged text", () => {
  const text = "const value = [1, 2, 3];\n".repeat(1500);
  const starts = lineStarts(text);
  const path = "large.ts";
  const preview = openingSyntax(text, path, starts)!;
  const full = syntax(text, path, starts);
  expect(preview.rows.slice(0, 80)).toEqual(full.rows.slice(0, 80));
  expect(full.rows.length).toBe(starts.length);
  expect(openingSyntax(text, path, starts)).toBeUndefined();
  expect(color(text, path)).toBe(full);
  expect(color(text + "()", path).pairs.get(text.length)).toBe(text.length + 1);
  expect(openingSyntax("x".repeat(400001), path, [0])).toBeUndefined();
});
// Each line as "text:kind" pieces, so a failure reads like the painted code.
const paint = (text: string, path: string) =>
  color(text, path).rows.map((row) =>
    row.map(({ start, end, kind }) => text.slice(start, end) + ":" + kind),
  );
const line = (text: string, path: string) => paint(text, path)[0];

test("a template literal colors its interpolations as code, across lines", () => {
  expect(paint("const s = `a ${fn(b)} 'c'\n${1} (`;", "a.ts")).toEqual([
    [
      "const:keyword",
      "s:type",
      "=:operator",
      "`a $:string",
      "{:bracket0",
      "fn:function",
      "(:bracket1",
      "b:identifier",
      "):bracket1",
      "}:bracket0",
      " 'c':string",
    ],
    ["$:string", "{:bracket0", "1:numeric", "}:bracket0", " (`:string"],
  ]);
});

test("a regex literal with quotes and brackets is one string, division is not", () => {
  const code = "const re = /[\"'(]\\/{2}/g, half = size / 2;";
  expect(line(code, "a.js")).toEqual([
    "const:keyword",
    "re:type",
    "=:operator",
    "/[\"'(]\\/{2}/g:string",
    "half:type",
    "=:operator",
    "size:identifier",
    "/:operator",
    "2:numeric",
  ]);
  expect(color(code, "a.js").pairs.size).toBe(0);
});

test("TypeScript keeps its colors for keywords, declarations, parameters and types", () => {
  expect(line("import type { A } from './a';", "a.ts")).toEqual([
    "import:flow",
    "type:flow",
    "{:bracket0",
    "A:identifier",
    "}:bracket0",
    "from:flow",
    "'./a':string",
  ]);
  expect(
    line("async function run<T>(query: string, { all }: Opts) { await query.go(NaN, all); }", "a.ts"),
  ).toEqual([
    "async:keyword",
    "function:keyword",
    "run:function",
    "<:operator",
    "T:named",
    ">:operator",
    "(:bracket0",
    "query:variable",
    "::operator",
    "string:named",
    "{:bracket1",
    "all:variable",
    "}:bracket1",
    "::operator",
    "Opts:named",
    "):bracket0",
    "{:bracket0",
    "await:flow",
    "query:variable",
    "go:function",
    "(:bracket1",
    "NaN:type",
    "all:variable",
    "):bracket1",
    "}:bracket0",
  ]);
  expect(line("class Foo { limit?: number; get(match = select) {} }", "a.ts")).toEqual([
    "class:keyword",
    "Foo:named",
    "{:bracket0",
    "limit:identifier",
    "?::operator",
    "number:named",
    "get:function",
    "(:bracket1",
    "match:variable",
    "=:operator",
    "select:identifier",
    "):bracket1",
    "{:bracket1",
    "}:bracket1",
    "}:bracket0",
  ]);
});

test("a TSX component separates tags, attributes, text and expressions", () => {
  const code = 'const App = () => (\n  <Box id="x" on={go}>\n    don\'t (stop) {name}\n  </Box>\n);';
  expect(paint(code, "a.tsx").slice(1)).toEqual([
    [
      "<:operator",
      "Box:tag",
      "id:type",
      "=:operator",
      '"x":string',
      "on:type",
      "=:operator",
      "{:bracket1",
      "go:identifier",
      "}:bracket1",
      ">:operator",
    ],
    ["{:bracket1", "name:identifier", "}:bracket1"],
    ["</:operator", "Box:tag", ">:operator"],
    ["):bracket0"],
  ]);
});

test("an HTML page colors script and style content in their own languages", () => {
  const page =
    '<p class="a">if (x)</p>\n<script>\nlet a = `b`;\n</script>\n<style>\nb { top: 1px }\n</style>\n' +
    '<script type="importmap">\n{ "a": 1 }\n</script>\n<!-- (\n-->';
  const rows = paint(page, "a.html");
  expect(rows[0]).toEqual([
    "<:operator",
    "p:tag",
    "class:type",
    "=:operator",
    '"a":string',
    ">:operator",
    "</:operator",
    "p:tag",
    ">:operator",
  ]);
  expect(rows[2]).toEqual(["let:keyword", "a:type", "=:operator", "`b`:string"]);
  expect(rows[5]).toEqual([
    "b:tag",
    "{:bracket0",
    "top:type",
    "::operator",
    "1px:numeric",
    "}:bracket0",
  ]);
  expect(rows[8]).toEqual(["{:bracket0", '"a":tag', "::operator", "1:numeric", "}:bracket0"]);
  expect(rows.slice(10)).toEqual([["<!-- (:comment"], ["-->:comment"]]);
});

test("a script tag that names TypeScript is colored as TypeScript", () => {
  const code = "interface A { b: string }";
  const own = line(code, "a.ts");
  expect(own).toContain("interface:keyword");
  for (const tag of ['<script lang="ts">', '<script type="text/typescript">', '<script lang="tsx">'])
    expect(paint(tag + "\n" + code + "\n</script>", "a.html")[1]).toEqual(own);
  // A script of another kind, such as a template, is no code.
  expect(paint('<script type="text/template">\nif (a) {}\n</script>', "a.html")[1]).toEqual([]);
  const plain = paint("<script>\n" + code + "\n</script>", "a.html")[1];
  expect(plain).not.toContain("interface:keyword");
});

test("CSS colors at-rules, selectors, custom properties and values", () => {
  expect(
    paint("@media (min-width: 2em) {\n  a.b { --c: #fff; margin: var(--c) 0 }\n}", "a.css"),
  ).toEqual([
    [
      "@media:keyword",
      "(:bracket0",
      "min-width:type",
      "::operator",
      "2em:numeric",
      "):bracket0",
      "{:bracket0",
    ],
    [
      "a:tag",
      ".b:named",
      "{:bracket1",
      "--c:variable",
      "::operator",
      "#fff:numeric",
      "margin:type",
      "::operator",
      "var:function",
      "(:bracket2",
      "--c:variable",
      "):bracket2",
      "0:numeric",
      "}:bracket1",
    ],
    ["}:bracket0"],
  ]);
});

test("JSON tells keys from values at any depth, and jsonc allows comments and trailing commas", () => {
  const nested = (minus: string[]) => [
    "{:bracket0",
    '"a":tag',
    "::operator",
    "[:bracket1",
    ...minus,
    "null:type",
    '"b: c":string',
    "{:bracket2",
    '"d":tag',
    "::operator",
    "true:type",
    "}:bracket2",
    "]:bracket1",
    "}:bracket0",
  ];
  expect(line('{ "a": [-1.5e3, null, "b: c", { "d": true }] }', "a.json")).toEqual(
    nested(["-1.5e3:numeric"]),
  );
  expect(line('{ "a": [-1, null, "b: c", { "d": true, }], } // [', "tsconfig.json")).toEqual([
    ...nested(["-:operator", "1:numeric"]),
    "// [:comment",
  ]);
});

test("bracket pairs skip strings, comments and text, and touching brackets stay separate", () => {
  const code = "f(')', /* ( */ [`(`]); // {\ng()";
  const { pairs, rows } = color(code, "a.ts");
  expect([...pairs].sort(([a], [b]) => a - b)).toEqual([
    [1, 20],
    [15, 19],
    [19, 15],
    [20, 1],
    [29, 30],
    [30, 29],
  ]);
  expect(rows[1].map(({ start, end }) => [start, end])).toEqual([
    [28, 29],
    [29, 30],
    [30, 31],
  ]);
});

test("an unmatched closer is a keyword and leaves later pairs alone", () => {
  const { pairs } = color("a);\nb(c);", "a.ts");
  expect(paint("a);\nb(c);", "a.ts")).toEqual([
    ["a:identifier", "):keyword"],
    ["b:function", "(:bracket0", "c:identifier", "):bracket0"],
  ]);
  expect([...pairs]).toEqual([
    [5, 7],
    [7, 5],
  ]);
});

test("a hunk that starts inside a class, a tag, a rule or an object keeps its colors", () => {
  expect(line("  private run(a: string): void;\n}\n\nexport {};", "a.ts")).toEqual([
    "private:keyword",
    "run:function",
    "(:bracket0",
    "a:variable",
    "::operator",
    "string:named",
    "):bracket0",
    "::operator",
    "void:keyword",
  ]);
  const attributes = paint('    title="x"\n  >\n    it\'s\n  </b>\n);\nlet a = 1;', "a.tsx");
  expect(attributes[0]).toEqual(["title:type", "=:operator", '"x":string']);
  expect(attributes[2]).toEqual([]);
  expect(attributes[3]).toEqual(["</:operator", "b:tag", ">:operator"]);
  expect(attributes[5]).toEqual(["let:keyword", "a:type", "=:operator", "1:numeric"]);
  expect(line("  color: red;\n}\nb {}", "a.css")).toEqual([
    "color:type",
    "::operator",
    "red:identifier",
  ]);
  expect(line('  "a": "b",\n  },', "a.json")).toEqual(['"a":tag', "::operator", '"b":string']);
});

test("editing a cached file gives the same tokens as parsing it fresh", async () => {
  const source = await Bun.file(import.meta.dir + "/source.tsx").text();
  color(source, "edited.tsx");
  const at = source.indexOf("export const Source");
  const edits = [
    source.slice(0, at) + "const added = `${(x: number) => x}`;\n" + source.slice(at),
    source.slice(0, at) + "/* open\n" + source.slice(at),
    source.replace("const none", "const some"),
    source.slice(at),
    source,
  ];
  edits.forEach((text, i) => {
    expect(color(text, "edited.tsx")).toEqual(color(text, i + "/fresh.tsx"));
  });
});

test("a registered language is highlighted, other files keep the lexer, plain text stays plain", () => {
  expect(line("let a = 1", "a.plug")).toEqual(["let:keyword", "a:type", "=:operator", "1:numeric"]);
  const remove = registerLanguage({ id: "plug", extensions: [".plug"], parser: parsers.css });
  expect(line("a { top: 1px }", "a.plug")).toContain("top:type");
  remove();
  expect(line("def run(a): # (", "a.py")).toEqual([
    "def:keyword",
    "run:function",
    "(:bracket0",
    "a:identifier",
    "):bracket0",
    "::operator",
    "# (:comment",
  ]);
  expect(color("let a", "a.txt").rows).toEqual([]);
  expect(color("a".repeat(400_001), "a.ts").rows).toEqual([]);
});
