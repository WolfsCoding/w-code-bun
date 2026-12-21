import { expect, test } from "bun:test";
import { changedWords, stackedCode, withContext } from "./changes-code";
import { parsePatch } from "./changes-patch";

test("full context preserves Git coordinates and attaches each hunk control to its first changed line", () => {
  const patch = "@@ -2,2 +2,3 @@\n two\n+extra\n three\n@@ -6,2 +7,2 @@\n-old\n+new\n seven\n";
  const { rows } = parsePatch(patch, false);
  const disk = "one\r\ntwo\r\nextra\r\nthree\r\nfour\r\nfive\r\nnew\r\nseven\r\n";
  const context = withContext(rows, disk)!;
  expect(context.filter((row) => row.left?.change).map((row) => row.left)).toEqual(
    rows.filter((row) => row.left?.change).map((row) => row.left),
  );
  expect(context.filter((row) => row.hunkIndex !== undefined).map((row) => row.left?.text)).toEqual([
    "extra",
    "old",
  ]);
  expect(context[5].left).toEqual({ sign: " ", text: "five", old: 5, next: 6 });
  expect(context.at(-1)?.left).toEqual({ sign: " ", text: "", old: 8, next: 9 });
  expect(withContext(rows, disk.replace("new", "stale"))).toBeUndefined();
  expect(withContext(rows, disk.replace("three", "changed context"))).toBeUndefined();
  expect(withContext(rows, disk + "x\n".repeat(500))).toBeUndefined();
  expect(withContext(rows, disk + "x".repeat(80000))).toBeUndefined();
});

test("word changes highlight individual tokens, whitespace, and additions without splitting Unicode", () => {
  function words(a: string, b: string) {
    return changedWords(a, b).map((ranges, i) =>
      ranges.map(({ start, end }) => [a, b][i].slice(start, end)),
    );
  }
  expect(words("limit = 10", "limit = 20")).toEqual([["10"], ["20"]]);
  expect(words("tag.lower()", "tag.trim().lower()")).toEqual([[], ["trim()."]]);
  expect(words("🍎 red + café", "🍏 red + ázul")).toEqual([
    ["🍎", "café"],
    ["🍏", "ázul"],
  ]);
  expect(words("a  b", "a b")).toEqual([["  "], [" "]]);
  expect(words("", "")).toEqual([[], []]);
  expect(words("a + ".repeat(120), "b + ".repeat(120))[0]).toHaveLength(1);
});

test("stacked syntax keeps each side independent, preserves token text, and restarts at gaps", () => {
  const patch =
    "@@ -1,2 +1,2 @@\n-/* old\n+const value = 20;\n return value;\n@@ -22 +22 @@\n-const x = 'old word';\n\\ No newline at end of file\n+const x = 'new word';\n\\ No newline at end of file\n";
  const { rows } = parsePatch(patch, false);
  const code = stackedCode(rows, "demo.ts");
  for (const [line, runs] of code) expect(runs.map((r) => r.text).join("")).toBe(line.text);
  const tokens = [...code.values()];
  expect(tokens.map((runs) => runs[0].kind)).toEqual([
    "comment",
    "keyword",
    "flow",
    "keyword",
    "keyword",
  ]);
  expect(tokens[3].filter((r) => r.changed)).toEqual([{ text: "old", changed: true, kind: "string" }]);
  expect(tokens[4].filter((r) => r.changed)).toEqual([{ text: "new", changed: true, kind: "string" }]);
  expect([...stackedCode(rows, "demo.txt").values()].flat().every((r) => !r.kind)).toBe(true);
});
