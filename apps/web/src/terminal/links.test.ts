import { expect, test } from "bun:test";
import { findLinks, groupLinks, promptFolder } from "./links";

const root = "C:\\My Code\\orbit";
/** The first links that would win when only `files` exist, as the page picks them. */
function links(text: string, ...files: string[]) {
  const ends: number[][] = [];
  return findLinks(text, root).flatMap((link) => {
    if ("path" in link && !files.includes(link.path)) return [];
    if (ends.some(([a, b]) => link.start < b && a < link.end)) return [];
    ends.push([link.start, link.end]);
    const shown = text.slice(link.start, link.end);
    return [
      "url" in link ? { shown, url: link.url } : { shown, at: [link.path, link.line, link.column] },
    ];
  });
}
const one = (text: string, path: string) => links(text, path)[0];

test("web addresses end before the punctuation around them", () => {
  const urls = (text: string) => links(text).map((link) => link.url);
  expect(urls("  ➜  Local:   http://localhost:5173/")).toEqual(["http://localhost:5173/"]);
  expect(urls("see (https://a.dev/x_(y)?q=1#z). And <https://b.dev>, ok")).toEqual([
    "https://a.dev/x_(y)?q=1#z",
    "https://b.dev",
  ]);
  expect(urls('{"url":"https://c.dev/a"}, ftp://d.dev https://')).toEqual(["https://c.dev/a"]);
});
test.each([
  ["src/a.ts:12:5 - error TS2322: no", "src/a.ts", 12, 5, "src/a.ts:12:5"],
  ["src/a.ts(12,5): error TS2322: no", "src/a.ts", 12, 5, "src/a.ts(12,5)"],
  ["    at run (C:\\code\\a.ts:3:9)", "C:\\code\\a.ts", 3, 9, "C:\\code\\a.ts:3:9"],
  ["  --> crates/x/main.rs:3:5", "crates/x/main.rs", 3, 5, "crates/x/main.rs:3:5"],
  ["(fail) test [./src/a.test.ts:7]", "./src/a.test.ts", 7, undefined, "./src/a.test.ts:7"],
  ['  File "/srv/my app/a.py", line 12, in run', "/srv/my app/a.py", 12, undefined, "/srv/my app/a.py"],
  ["   at X.Run() in C:\\x\\a.cs:line 29", "C:\\x\\a.cs", 29, undefined, "C:\\x\\a.cs:line 29"],
  ["PHP Warning: no in /x/a.php on line 4", "/x/a.php", 4, undefined, "/x/a.php"],
  ["./run.sh: 3: foo: not found", "./run.sh", 3, undefined, "./run.sh"],
  ["Makefile:2: *** missing separator.", "Makefile", 2, undefined, "Makefile:2"],
  ["./src/a.js:function run() {", "./src/a.js", undefined, undefined, "./src/a.js"],
  ["src/a.js:42:const a = 1", "src/a.js", 42, undefined, "src/a.js:42"],
  ["Changed README.md.", "README.md", undefined, undefined, "README.md"],
  ["+++ b/src/a.ts", "src/a.ts", undefined, undefined, "src/a.ts"],
  ["--config=conf/a.json", "conf/a.json", undefined, undefined, "conf/a.json"],
  ["app/(shop)/[id]/page.tsx:8:1", "app/(shop)/[id]/page.tsx", 8, 1, "app/(shop)/[id]/page.tsx:8:1"],
  [
    "C:/My Code/orbit/src/a.ts:4:2 x",
    "C:/My Code/orbit/src/a.ts",
    4,
    2,
    "C:/My Code/orbit/src/a.ts:4:2",
  ],
])("%s", (text, path, line, column, shown) => {
  expect(one(text, path)).toEqual({ shown, at: [path, line, column] });
});
test("a name with a position in it is that file when it exists", () => {
  expect(one("notes/app(1).md", "notes/app(1).md")?.at).toEqual([
    "notes/app(1).md",
    undefined,
    undefined,
  ]);
});
test("a long line without spaces is read quickly", () => {
  const started = performance.now();
  for (const unit of ["a", "a/", "(", ":1", "'", "a.b:"])
    findLinks(unit.repeat(10_000 / unit.length), root);
  expect(performance.now() - started).toBeLessThan(500);
});
test("the readings of one place are kept together, apart from other places", () => {
  const groups = groupLinks(findLinks("a/x.ts:1:2 https://a.dev b/y.ts", root));
  expect(groups.map(([first]) => ("url" in first ? first.url : first.path))).toEqual([
    "a/x.ts",
    "https://a.dev",
    "b/y.ts",
  ]);
});
test("Windows prompts name their folder", () => {
  expect(promptFolder("PS C:\\code\\my app> bun test", root)).toBe("C:\\code\\my app");
  expect(promptFolder("C:\\code>dir", root)).toBe("C:\\code");
  expect(promptFolder("error C:\\code> x", root)).toBeUndefined();
});
test.each([
  [["C:"], "C:\\"],
  [["C:", "code", "my app"], "C:\\code\\my app\\"],
  [["\\\\host", "share"], "\\\\host\\share\\"],
  [["…", "My Code", "orbit"], root],
  [["…", "orbit", "src"], root + "\\src"],
  [["…", "src", "deep"], root + "\\src\\deep"],
  [["src"], root + "\\src"],
  [["…-name"], root],
])("the chips %p name their folder", (chips, folder) => {
  expect(promptFolder(`\ue0b6 ${chips.join(" \ue0b0 ")} \ue0b4 ❯ bun test`, root)).toBe(folder);
});
