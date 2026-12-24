import { expect, test } from "bun:test";
import { withContext } from "./code";
import { rowOf } from "./comments";
import {
  hunkPreviews,
  parsePatch,
  rangeChanges,
  shownSelection,
  whitespacePreview,
  type Row,
} from "./patch";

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

const rowsOf = (rows: Row[]) =>
  rows.map(({ left, right }) => [left, right].map((l) => l && l.sign + l.text));
const stacked = (rows: Row[]) => rowsOf(rows).map(([left]) => left);
const full = (patch: string, split: boolean, disk: string) =>
  withContext(parsePatch(patch, split).rows, disk, split)!;

test("a line ending conversion keeps only the real edit and its Git ordinals", () => {
  const control = "@@ -1,3 +1,3 @@\n-if (ok) {\n-  run();\n-}\n+if (ok) {\r\n+\tgo();\r\n+}\r\n";
  const rows = full(control, false, "if (ok) {\r\n\tgo();\r\n}\r\n");
  for (const show of [false, true]) {
    const view = whitespacePreview(rows, false, show)!;
    expect(stacked(view.rows)).toEqual([" if (ok) {", "-  run();", "+\tgo();", " }", " "]);
    expect([view.whitespace, view.plain, view.hidden]).toEqual([false, false, "Line ending"]);
    expect([...view.hunks]).toEqual([[0, true]]);
    expect(view.rows[0]).toEqual({
      left: { sign: " ", old: 1, next: 1, text: "if (ok) {" },
      hunkIndex: 0,
    });
    expect(view.rows[1].left).toEqual(rows[1].left!);
    expect(view.rows[2].left?.change).toEqual({ hunk: 0, index: 4 });
  }
  const endings = "@@ -1,2 +1,2 @@\n-x();\n-y();\n+x();\r\n+y();\r\n";
  for (const show of [false, true]) {
    const view = whitespacePreview(full(endings, true, "x();\r\ny();\r\n"), true, show)!;
    expect(rowsOf(view.rows)).toEqual([
      [" x();", " x();"],
      [" y();", " y();"],
      [" ", " "],
    ]);
    expect([view.whitespace, view.plain]).toEqual([false, true]);
  }
});

test("trim whitespace hides by default and shows as replacements on request", () => {
  const spaces = "@@ -1,2 +1,2 @@\n-one  \n-\t  two\n+one\n+  two \n";
  const disk = "one\n  two \n";
  const hidden = whitespacePreview(full(spaces, false, disk), false, false)!;
  expect(stacked(hidden.rows)).toEqual([" one", "   two ", " "]);
  expect([hidden.whitespace, hidden.plain, hidden.hidden]).toEqual([true, true, "Whitespace"]);
  expect(hidden.rows.some((row) => row.left?.change)).toBe(false);
  const split = whitespacePreview(full(spaces, true, disk), true, false)!;
  expect(rowsOf(split.rows)).toEqual([
    [" one  ", " one"],
    [" \t  two", "   two "],
    [" ", " "],
  ]);
  // Nothing is hidden once every difference shows, so the Git rows stand.
  expect(whitespacePreview(full(spaces, false, disk), false, true)).toBeUndefined();

  const terms = "@@ -1,3 +1,3 @@\n-if (ok) {\n-  run();\n-}\n+if (ok) {\r\n+\trun();\r\n+}\r\n";
  const text = "if (ok) {\r\n\trun();\r\n}\r\n";
  const shown = whitespacePreview(full(terms, true, text), true, true)!;
  expect(rowsOf(shown.rows)).toEqual([
    [" if (ok) {", " if (ok) {"],
    ["-  run();", "+\trun();"],
    [" }", " }"],
    [" ", " "],
  ]);
  expect(whitespacePreview(full(terms, false, text), false, false)!.plain).toBe(true);
});

test("an insertion between hidden lines becomes a whole-line change", () => {
  const rows = full("@@ -1,2 +1,3 @@\n-a\n-  b\n+a\r\n+x\r\n+\tb\r\n", false, "a\r\nx\r\n\tb\r\n");
  const view = whitespacePreview(rows, false, false)!;
  expect(stacked(view.rows)).toEqual([" a", "+x", " \tb", " "]);
  expect(view.rows[1].left).toEqual({ ...rows[3].left!, whole: true });
  expect(rows[3].left?.whole).toBeUndefined();
  const pure = full("@@ -1 +1,2 @@\n one\n+two\n", false, "one\ntwo\n");
  expect(whitespacePreview(pure, false, false)).toBeUndefined();
});

test("a hunk that hides nothing keeps its Git rows and its hunk control, a hunk that hides an edit is named", () => {
  const patch =
    "@@ -1,3 +1,3 @@\n one\n-  two\n+\ttwo\n three\n@@ -20,3 +20,3 @@\n keep\n-old\n+new\n last\n";
  const filler = Array.from({ length: 16 }, (_, i) => "line " + (i + 4));
  const disk = ["one", "\ttwo", "three", ...filler, "keep", "new", "last", ""].join("\n");
  for (const split of [false, true]) {
    const rows = full(patch, split, disk);
    const view = whitespacePreview(rows, split, false)!;
    expect([...view.hunks]).toEqual([[0, true]]);
    const real = rows.filter((row) => (row.left?.change ?? row.right?.change)?.hunk === 1);
    expect(real[0].hunkIndex).toBe(1);
    expect(view.rows.filter((row) => row.left?.change || row.right?.change)).toEqual(real);
    // The hidden pair keeps the place of its hunk control without a Git ordinal.
    const hidden = view.rows.find((row) => row.left?.text.trim() === "two")!;
    expect([hidden.left?.change, hidden.left?.sign, hidden.hunkIndex]).toEqual([undefined, " ", 0]);
  }
});

test("where W Code and Git disagree the view is W Code's and only Git's own lines can be selected", () => {
  const patch = [
    "@@ -1,8 +1,10 @@",
    " function run(items) {",
    "-  for (const item of items) {",
    "-    visit(item);",
    "+  if (items) {",
    "+    for (const item of items) {",
    "+      visit(item);",
    " ",
    "-    count(item);",
    "+      count(item);",
    "+    }",
    "   }",
    "-  return items.length;",
    "+  return items.size;",
    " }",
    "",
  ].join("\n");
  const disk =
    "function run(items) {\n  if (items) {\n    for (const item of items) {\n      visit(item);\n\n      count(item);\n    }\n  }\n  return items.size;\n}\n";
  const changed = (rows: Row[]) =>
    rows.flatMap(({ left, right }) =>
      [left, right].flatMap((line) =>
        line && line.sign !== " " ? [[line.sign + line.text.trim(), line.change?.index]] : [],
      ),
    );
  for (const split of [false, true]) {
    const rows = full(patch, split, disk);
    // Git moves the closing brace of the loop, W Code adds the one after it.
    const view = whitespacePreview(rows, split, false)!;
    expect(changed(view.rows)).toEqual([
      ["+if (items) {", 2],
      ["-return items.length;", 8],
      ["+}", undefined],
      ["+return items.size;", 9],
    ]);
    expect([[...view.hunks], view.hidden]).toEqual([[[0, true]], "Whitespace"]);
    // With whitespace shown nothing is hidden, but two braces are not Git's lines.
    const shown = whitespacePreview(rows, split, true)!;
    expect(changed(shown.rows).filter(([, index]) => index === undefined)).toEqual([
      ["-}", undefined],
      ["+}", undefined],
    ]);
    expect(changed(shown.rows).length).toBe(12);
    expect([[...shown.hunks], shown.hidden]).toEqual([[[0, false]], undefined]);
  }
});

test("a selection made in the raw view loses the lines a projected view hides", () => {
  const patch =
    "@@ -1,3 +1,3 @@\n one\n-  two\n+\ttwo\n three\n@@ -20,3 +20,3 @@\n keep\n-old\n+new\n last\n";
  const filler = Array.from({ length: 16 }, (_, i) => "line " + (i + 4));
  const disk = ["one", "\ttwo", "three", ...filler, "keep", "new", "last", ""].join("\n");
  const raw = full(patch, false, disk);
  const view = whitespacePreview(raw, false, false)!.rows;
  const anchor = { hunk: 0, index: 0 };
  const indent = { anchor, hunks: new Map([[0, new Set([0, 1])]]), count: 2 };
  expect(shownSelection(indent, raw)).toBe(indent);
  expect(shownSelection(indent, view)).toBeUndefined();
  const both = {
    anchor,
    hunks: new Map([
      [0, new Set([0, 1])],
      [1, new Set([1])],
    ]),
    count: 3,
  };
  expect(shownSelection(both, view)).toEqual({ anchor, hunks: new Map([[1, new Set([1])]]), count: 1 });
  expect(shownSelection(undefined, view)).toBeUndefined();
});

test("a compact patch hides whitespace hunk by hunk and keeps its line numbers", () => {
  const patch =
    "@@ -11,3 +11,3 @@\n one\n-  two\n+\ttwo\n three\n@@ -20,4 +20,4 @@\n keep\n-old\n-same \n+new\n+same\n last";
  for (const split of [false, true]) {
    const { rows } = parsePatch(patch, split);
    const view = hunkPreviews(rows, split)!;
    expect(view.rows.map((row) => row.hunk).filter(Boolean)).toEqual(["@@ -20,4 +20,4 @@"]);
    expect([...view.hunks]).toEqual([
      [0, true],
      [1, true],
    ]);
    expect([view.plain, view.hidden]).toEqual([false, "Whitespace"]);
    const last = view.rows.at(-1)!;
    expect([last.left?.old, (last.right ?? last.left)?.next]).toEqual([23, 23]);
    const kept = hunkPreviews(rows, split, (hunk) => rowOf(hunk, { side: "new", line: 12 }) >= 0)!;
    expect(kept.rows[0].hunk).toBe("@@ -11,3 +11,3 @@");
    expect(kept.rows[2].left).toMatchObject({ sign: " ", old: 12, next: 12 });
  }
  expect(hunkPreviews(parsePatch("@@ -1 +1 @@\n-a\n+b", false).rows, false)).toBeUndefined();
});
