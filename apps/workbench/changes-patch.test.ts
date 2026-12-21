import { expect, test } from "bun:test";
import { parsePatch, rangeChanges, whitespacePreview } from "./changes-patch";

const patch = [
  "diff --git a/file b/file",
  "--- a/file",
  "+++ b/file",
  "@@ -8,3 +8,4 @@ context",
  " one",
  "-old",
  "+new",
  "+++literal",
  " three",
  "@@ -22 +23,0 @@",
  "-gone",
  "\\ No newline at end of file",
].join("\n");

test("stacked patches count content and restart line numbers at each hunk", () => {
  const { rows, added, removed } = parsePatch(patch, false);
  expect([added, removed]).toEqual([2, 2]);
  expect(rows[4].left).toEqual({
    sign: "+",
    next: 10,
    text: "++literal",
    change: { hunk: 0, index: 2 },
  });
  expect(rows[5].left).toEqual({ sign: " ", old: 10, next: 11, text: "three" });
  expect(rows[7].left?.old).toBe(22);
  expect(rows[7].left?.change).toEqual({ hunk: 1, index: 0 });
  expect(rows[8].left?.change).toBeUndefined();
  expect(rows.at(-1)?.hunk).toContain("No newline");
});
test("split patches align unequal runs and preserve rename metadata", () => {
  const { rows } = parsePatch(patch, true);
  expect([rows[2].left?.text, rows[2].right?.text]).toEqual(["old", "new"]);
  expect(rows[3].left).toBeUndefined();
  expect(rows[3].right?.text).toBe("++literal");
  expect(rows[2].left?.change).toEqual({ hunk: 0, index: 0 });
  expect(rows[2].right?.change).toEqual({ hunk: 0, index: 1 });
  expect(rows[3].right?.change).toEqual({ hunk: 0, index: 2 });
  expect(rows[4].left?.text).toBe(rows[4].right?.text);
  expect(parsePatch("similarity index 100%\nrename from a\nrename to b", true).metadata).toEqual([
    "rename from a",
    "rename to b",
  ]);
});

test("ranges use displayed rows across hunks without confusing equal ordinals", () => {
  const changes = "@@ -1,2 +1,2 @@\n-a\n-b\n+A\n+B\n@@ -12 +12 @@\n-old\n+new\n";
  const { rows } = parsePatch(changes, true);
  const p = (hunk: number, index: number) => ({ hunk, index });
  expect(rangeChanges(rows, p(0, 1), p(0, 3))).toEqual([p(0, 1), p(0, 3)]);
  expect(rangeChanges(rows, p(0, 3), p(0, 2))).toEqual([p(0, 2), p(0, 3)]);
  expect(rangeChanges(rows, p(1, 0), p(1, 1))).toEqual([p(1, 0), p(1, 1)]);
  expect(rangeChanges(rows, p(0, 3), p(1, 1))).toEqual([p(0, 3), p(1, 1)]);
  expect(rangeChanges(rows, p(1, 1), p(0, 1))).toEqual([p(0, 1), p(0, 3), p(1, 0), p(1, 1)]);
  expect(rangeChanges(parsePatch(changes, false).rows, p(1, 0), p(0, 2))).toEqual([
    p(0, 2),
    p(0, 3),
    p(1, 0),
  ]);
});

const rowsOf = (rows: ReturnType<typeof parsePatch>["rows"]) =>
  rows
    .filter((row) => !row.hunk)
    .map(({ left, right }) => [left, right].map((l) => l && l.sign + l.text));

test("a line ending conversion keeps only the real edit and its Git ordinals", () => {
  const control = "@@ -1,3 +1,3 @@\n-if (ok) {\n-  run();\n-}\n+if (ok) {\r\n+\tgo();\r\n+}\r\n";
  const { rows } = parsePatch(control, false);
  for (const show of [false, true]) {
    const view = whitespacePreview(rows, false, show)!;
    expect(rowsOf(view.rows).map(([left]) => left)).toEqual([
      " if (ok) {",
      "-  run();",
      "+\tgo();",
      " }",
    ]);
    expect([view.whitespace, view.plain]).toEqual([false, false]);
    expect(view.rows[1].left).toEqual({ sign: " ", old: 1, next: 1, text: "if (ok) {" });
    expect(view.rows[2].left).toBe(rows[2].left!);
    expect(view.rows[3].left).toBe(rows[5].left!);
    expect(view.rows[3].left?.change).toEqual({ hunk: 0, index: 4 });
  }
  const endings = parsePatch("@@ -1,2 +1,2 @@\n-x();\n-y();\n+x();\r\n+y();\r\n", true).rows;
  for (const show of [false, true]) {
    const view = whitespacePreview(endings, true, show)!;
    expect(rowsOf(view.rows)).toEqual([
      [" x();", " x();"],
      [" y();", " y();"],
    ]);
    expect([view.whitespace, view.plain]).toEqual([false, true]);
  }
});

test("trim whitespace hides by default and shows as replacements on request", () => {
  const spaces = "@@ -1,2 +1,2 @@\n-one  \n-\t  two\n+one\n+  two \n";
  const stacked = parsePatch(spaces, false).rows;
  const hidden = whitespacePreview(stacked, false, false)!;
  expect(rowsOf(hidden.rows).map(([left]) => left)).toEqual([" one", "   two "]);
  expect([hidden.whitespace, hidden.plain]).toEqual([true, true]);
  expect(hidden.rows.some((row) => row.left?.change)).toBe(false);
  const split = whitespacePreview(parsePatch(spaces, true).rows, true, false)!;
  expect(rowsOf(split.rows)).toEqual([
    [" one  ", " one"],
    [" \t  two", "   two "],
  ]);
  // Nothing is hidden once every difference shows, so the Git rows stand.
  expect(whitespacePreview(stacked, false, true)).toBeUndefined();

  const terms = "@@ -1,3 +1,3 @@\n-if (ok) {\n-  run();\n-}\n+if (ok) {\r\n+\trun();\r\n+}\r\n";
  const shown = whitespacePreview(parsePatch(terms, true).rows, true, true)!;
  expect(rowsOf(shown.rows)).toEqual([
    [" if (ok) {", " if (ok) {"],
    ["-  run();", "+\trun();"],
    [" }", " }"],
  ]);
  expect(whitespacePreview(parsePatch(terms, false).rows, false, false)!.plain).toBe(true);
});

test("an insertion between hidden lines becomes a whole-line change", () => {
  const { rows } = parsePatch("@@ -1,2 +1,3 @@\n-a\n-  b\n+a\r\n+x\r\n+\tb\r\n", false);
  const view = whitespacePreview(rows, false, false)!;
  expect(rowsOf(view.rows).map(([left]) => left)).toEqual([" a", "+x", " \tb"]);
  expect(view.rows[2].left).toEqual({ ...rows[4].left!, whole: true });
  expect(rows[4].left?.whole).toBeUndefined();
  const pure = parsePatch("@@ -1 +1,2 @@\n one\n+two\n", false).rows;
  expect(whitespacePreview(pure, false, false)).toBeUndefined();
});

test("a hunk that hides nothing keeps its Git rows and its hunk control, a hunk that hides an edit is named", () => {
  const patch =
    "@@ -1,3 +1,3 @@\n one\n-  two\n+\ttwo\n three\n@@ -20,3 +20,3 @@\n keep\n-old\n+new\n last\n";
  for (const split of [false, true]) {
    const { rows } = parsePatch(patch, split);
    const view = whitespacePreview(rows, split, false)!;
    expect([...view.hunks]).toEqual([0]);
    const real = rows.filter((row) => (row.left?.change ?? row.right?.change)?.hunk === 1);
    expect(view.rows.slice(-real.length - 1, -1)).toEqual(real);
    expect(view.rows.filter((row) => row.left?.change || row.right?.change)).toEqual(real);
    // The hidden pair keeps the place of its hunk control without a Git ordinal.
    const hidden = view.rows.find((row) => row.left?.text.trim() === "two")!;
    expect([hidden.left?.change, hidden.left?.sign]).toEqual([undefined, " "]);
  }
});
