import { expect, test } from "bun:test";
import { applyEdits } from "../../edits";
import { caret } from "../../model";
import type { Calls, Request, WebLanguage } from "./messages";
import { answer, plain } from "./worker";

const format = { tabSize: 2, spaces: true };
// A bar in the text marks the position asked about.
async function ask<K extends keyof Calls>(
  kind: K,
  language: WebLanguage,
  marked: string,
  name = "file",
) {
  const position = marked.indexOf("|");
  const text = position < 0 ? marked : marked.replace("|", "");
  const result = await answer({ id: 1, kind, language, name, text, position, format } as Request);
  return result as Calls[K]["result"] | undefined;
}
const labels = (list?: Calls["complete"]["result"]) => list?.items.map((item) => item.label);
const formatted = async (language: WebLanguage, text: string) =>
  applyEdits(text, (await ask("format", language, text)) ?? [], caret(0))?.text;

test("a snippet becomes text with the caret on its first stop", () => {
  expect(plain('class="$1"')).toEqual({ text: 'class=""', caret: 7 });
  expect(plain("rgb(${1:red} ${2:green})$0")).toEqual({ text: "rgb( )", caret: 4 });
  expect(plain("color: $0;")).toEqual({ text: "color: ;", caret: 7 });
  expect(plain("${2|a,b|} \\$1 \\}")).toEqual({ text: " $1 }", caret: 0 });
  expect(plain("plain")).toEqual({ text: "plain", caret: undefined });
});

test("CSS completes properties and values, explains them and reports mistakes", async () => {
  const properties = await ask("complete", "css", "a { backgr| }");
  const color = properties?.items.find((item) => item.label === "background-color");
  expect(color).toMatchObject({
    kind: "property",
    insert: "background-color: ;",
    caret: 18,
    retrigger: true,
    range: { start: 4, end: 10 },
    data: { documentation: expect.stringContaining("background color") },
  });
  expect(labels(await ask("complete", "css", "a { display: | }"))).toContain("flex");
  expect(await ask("hover", "css", "a { dis|play: flex }")).toMatchObject({
    start: 4,
    end: 17,
    documentation: expect.stringContaining("box"),
  });
  expect(await ask("check", "css", "a { colr: red }\nb { }\nc { color: }")).toEqual([
    {
      start: 4,
      end: 8,
      severity: "warning",
      code: "css(unknownProperties)",
      message: "Unknown property: 'colr'",
    },
    {
      start: 16,
      end: 17,
      severity: "warning",
      code: "css(emptyRules)",
      message: "Do not use empty rulesets",
    },
    {
      start: 33,
      end: 34,
      severity: "error",
      code: "css(css-propertyvalueexpected)",
      message: "property value expected",
    },
  ]);
  expect(await formatted("css", "a{color:red}")).toBe("a {\n  color: red\n}");
  expect(await formatted("css", "a{color:red}\n")).toBe("a {\n  color: red\n}\n");
});

test("HTML completes tags and attributes, closes tags and pairs them", async () => {
  expect(
    (await ask("complete", "html", "<di|"))?.items.find((item) => item.label === "div"),
  ).toMatchObject({
    kind: "tag",
    range: { start: 1, end: 3 },
    data: { documentation: expect.any(String) },
  });
  const href = (await ask("complete", "html", "<a hr|></a>"))?.items.find(
    (item) => item.label === "href",
  );
  expect(href).toMatchObject({
    kind: "attribute",
    insert: 'href=""',
    caret: 6,
    range: { start: 3, end: 5 },
  });
  expect(labels(await ask("complete", "html", "<p></|"))).toContain("/p");
  expect(await ask("closeTag", "html", "<section>|")).toBe("</section>");
  expect(await ask("closeTag", "html", "<br>|")).toBeUndefined();
  expect(await ask("highlights", "html", "<d|iv><p></p></div>")).toEqual([
    { start: 1, end: 4, write: false },
    { start: 14, end: 17, write: false },
  ]);
  expect((await ask("hover", "html", "<bu|tton></button>"))?.documentation).toContain("button");
  expect(await formatted("html", "<ul><li>a</li></ul>")).toBe("<ul>\n  <li>a</li>\n</ul>");
  expect(await formatted("html", "<ul><li>a</li></ul>\n")).toBe("<ul>\n  <li>a</li>\n</ul>\n");
});

test("a style sheet inside a page gets the CSS service at its own offsets", async () => {
  const page = "<p>colr</p>\n<style>\np { colr: red; | }\n</style>";
  expect(labels(await ask("complete", "html", page))).toContain("display");
  expect(await ask("check", "html", page.replace("|", ""))).toEqual([
    expect.objectContaining({ start: 24, end: 28, code: "css(unknownProperties)" }),
  ]);
  expect(await ask("check", "html", "<p>no styles</p>")).toEqual([]);
  // A rule left open in one sheet does not reach into the next.
  const two = "<style>\na {\n</style>\n<p>}</p>\n<style>\nb { colr: red }\n</style>";
  expect(await ask("check", "html", two)).toEqual([
    expect.objectContaining({ start: 8, end: 9, code: "css(emptyRules)" }),
    expect.objectContaining({ start: 12, end: 12, code: "css(css-rcurlyexpected)" }),
    expect.objectContaining({ start: 42, end: 46, code: "css(unknownProperties)" }),
  ]);
  expect(labels(await ask("complete", "html", two.replace("colr: red", "display: |")))).toContain(
    "flex",
  );
  expect(await ask("closeTag", "html", "<style>a > b {} p >|</style>")).toBeUndefined();
});

test("JSON reports syntax, and comments only where the format has none", async () => {
  const text = '{\n  // why\n  "a": 1,\n  "a": 2,\n}';
  expect((await ask("check", "json", text))?.map((problem) => problem.message)).toEqual([
    "Comments are not permitted in JSON.",
    "Duplicate object key",
    "Duplicate object key",
    "Trailing comma",
  ]);
  expect((await ask("check", "jsonc", text))?.map((problem) => problem.message)).toEqual([
    "Duplicate object key",
    "Duplicate object key",
  ]);
  expect(await ask("check", "json", '{ "a": }')).toEqual([
    expect.objectContaining({ start: 7, end: 8, message: "Value expected", severity: "error" }),
  ]);
  expect(await formatted("json", '{"a":[1,2]}')).toBe('{\n  "a": [\n    1,\n    2\n  ]\n}');
  // Text that looks like a tab stop is inserted as it is.
  const again = await ask("complete", "json", '[{"k":"x$0y"},{"k":|}]');
  expect(again?.items.find((item) => item.label === '"x$0y"')).toMatchObject({
    insert: '"x$0y"',
    caret: undefined,
  });
});

test("package.json and tsconfig.json are suggested, explained and checked from their schemas", async () => {
  const type = await ask("complete", "json", '{\n  "type|",\n  "name": "w"\n}', "package.json");
  expect(type?.items.find((item) => item.label === "type")).toMatchObject({
    kind: "property",
    insert: '"type": ',
    range: { start: 4, end: 10 },
    retrigger: true,
    data: { documentation: expect.stringContaining("ES modules") },
  });
  expect(labels(await ask("complete", "json", '{ "type": | }', "package.json"))).toEqual([
    '"commonjs"',
    '"module"',
  ]);
  expect(await ask("hover", "json", '{ "scri|pts": {} }', "package.json")).toMatchObject({
    start: 2,
    end: 11,
    documentation: expect.stringContaining("of your package. The key"),
  });
  expect(await ask("check", "json", '{ "name": 1, "ava": 1 }', "package.json")).toEqual([
    {
      start: 10,
      end: 11,
      severity: "warning",
      code: "json",
      message: 'Incorrect type. Expected "string".',
    },
  ]);

  const options = '{ "compilerOptions": { "stri|" } }';
  for (const name of ["tsconfig.json", "jsconfig.json", "tsconfig.app.json"])
    expect(
      (await ask("complete", "jsonc", options, name))?.items.find((item) => item.label === "strict"),
    ).toMatchObject({ insert: '"strict": ', caret: 10, retrigger: true });
  expect(
    (await ask("hover", "jsonc", '{ "compilerOptions": { "tar|get": "es2022" } }', "tsconfig.json"))
      ?.documentation,
  ).toContain("[TSConfig reference](https://www.typescriptlang.org/tsconfig/#target)");
  // The schema lets every tsconfig hold comments, whatever the file is called.
  const problems = await ask(
    "check",
    "json",
    '{\n  // why\n  "compilerOptions": { "strict": "yes", },\n}',
    "tsconfig.app.json",
  );
  expect(problems?.map((problem) => problem.message)).toEqual(['Incorrect type. Expected "boolean".']);
});

test("a JSON file takes the schema it names, and no other file gets one", async () => {
  const text = '{ "compilerOptions": 1 }';
  expect(await ask("check", "json", text, "data.json")).toEqual([]);
  expect(await ask("hover", "json", '{ "compiler|Options": 1 }', "data.json")).toBeUndefined();
  const named = (schema: string) => `{ "$schema": "${schema}", "compilerOptions": 1 }`;
  for (const schema of [
    "https://json.schemastore.org/tsconfig",
    "https://www.schemastore.org/tsconfig.json",
  ])
    expect(await ask("check", "json", named(schema), "data.json")).toEqual([
      expect.objectContaining({ message: 'Incorrect type. Expected "object".' }),
    ]);
  // A schema that is not packed is never fetched, and checks nothing.
  expect(await ask("check", "json", named("https://example.com/schema.json"), "data.json")).toEqual([]);
  expect(await ask("check", "json", named("./schema.json"), "tsconfig.json")).toEqual([]);
});
