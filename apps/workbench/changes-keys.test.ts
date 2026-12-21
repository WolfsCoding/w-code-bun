import { expect, test } from "bun:test";
import {
  diffDestination,
  footerColumn,
  modelOffset,
  modifiedLines,
  movePosition,
  selectedText,
  type Target,
} from "./changes-keys";
import { withContext } from "./changes-code";
import { lineStarts } from "../../packages/editor/model";
import { wrapLine } from "./changes-wrap";
import { parsePatch } from "./changes-patch";

const lines = [
  { line: 45, text: "    const item045 = 450;" },
  { line: 46, text: "// x" },
  { line: 47, text: "" },
  { line: 48, text: "// value 🍅 after" },
  { line: 49, text: "// " + "abcdefghijklmnopqrstuvwxyz".repeat(4) },
  { line: 50, text: "export const item050 = 50;" },
];

test("modified movement skips original rows, hunk headers and omitted context", () => {
  for (const split of [true, false]) {
    const { rows } = parsePatch(
      "@@ -44,3 +44,2 @@\n same\n-old\n-red\n+new\n@@ -82,1 +81,1 @@\n-more\n+later\n",
      split,
    );
    const visible = modifiedLines(rows, split);
    expect(visible).toEqual([
      { line: 44, text: "same" },
      { line: 45, text: "new" },
      { line: 81, text: "later" },
    ]);
    expect(movePosition(visible, { line: 45, column: 4 }, "ArrowRight", 0)).toEqual({
      line: 81,
      column: 1,
    });
    expect(movePosition(visible, { line: 81, column: 1 }, "ArrowLeft", 0)).toEqual({
      line: 45,
      column: 4,
    });
    expect(movePosition(visible, { line: 45, column: 3 }, "Home", 0, true)).toEqual({
      line: 44,
      column: 1,
    });
    expect(movePosition(visible, { line: 45, column: 3 }, "End", 0, true)).toEqual({
      line: 81,
      column: 6,
    });
    expect(movePosition(visible, { line: 46, column: 3 }, "ArrowRight", 0)).toBeUndefined();
  }
});

test("Home toggles indentation and vertical movement keeps a preferred column through short rows", () => {
  let point: Target = { line: 45, column: 1 };
  for (const [key, line, column] of [
    ["Home", 45, 5],
    ["Home", 45, 1],
    ["End", 45, 25],
    ["ArrowDown", 46, 5],
    ["ArrowDown", 47, 1],
    ["ArrowDown", 48, 18],
    ["ArrowUp", 47, 1],
    ["ArrowUp", 46, 5],
    ["ArrowUp", 45, 25],
    ["ArrowRight", 46, 1],
    ["ArrowLeft", 45, 25],
  ] as const) {
    point = movePosition(lines, point, key, 70)!;
    expect([point.line, point.column]).toEqual([line, column]);
  }
  expect(movePosition(lines, point, "Tab", 70)).toBeUndefined();
  expect(movePosition(lines, point, "ArrowRight", 70, true)).toEqual({ line: 46, column: 3 });
});

test("word moves group separators and preserve underscores across lines", () => {
  const model = [
    { line: 50, text: "call(foo.bar, arg_name) += 123;" },
    { line: 51, text: "export const item051 = 51;" },
  ];
  let point: Target = { line: 50, column: 1 };
  for (const column of [5, 9, 13, 14, 23, 24, 27, 31, 32]) {
    point = movePosition(model, point, "ArrowRight", 0, true)!;
    expect(point).toEqual({ line: 50, column });
  }
  expect(movePosition(model, point, "ArrowRight", 0, true)).toEqual({ line: 51, column: 7 });
  point = { line: 51, column: 1 };
  for (const column of [28, 25, 15, 10, 6, 1]) {
    point = movePosition(model, point, "ArrowLeft", 0, true)!;
    expect(point).toEqual({ line: 50, column });
  }
});

test("PageDown and PageUp count visual rows and preserve the tabbed column", () => {
  const model = Array.from({ length: 100 }, (_, i) => ({
    line: i + 1,
    text: "export const item = 50;",
  }));
  model[44].text = "\tconst item045 = 450;";
  model[48].text = lines[4].text;
  for (const [columns, line] of [
    [70, 80],
    [34, 78],
  ]) {
    const down = movePosition(model, { line: 45, column: 2 }, "PageDown", columns, false, 4, 37)!;
    expect(down).toMatchObject({ line, column: 5 });
    expect(movePosition(model, down, "PageUp", columns, false, 4, 37)).toMatchObject({
      line: 45,
      column: 2,
    });
  }
  expect(footerColumn("\tconst", 2, 4)).toBe(5);
  expect(footerColumn("\tconst", 2, 2)).toBe(3);
  expect(wrapLine("\t\tfoo", 9, 4).breaks.length).toBeGreaterThan(0);
  expect(wrapLine("\t\tfoo", 9, 2).breaks).toEqual([]);
});

test("keyboard selection copies modified text only, in either direction", () => {
  for (const split of [true, false]) {
    const model = modifiedLines(
      parsePatch("@@ -1,3 +1,3 @@\n abc\n-old\n+🍅new\n tail\n", split).rows,
      split,
    );
    const start = { line: 1, column: 2 },
      end = { line: 3, column: 3 };
    expect(selectedText(model, { ...end, anchor: start })).toBe("bc\n🍅new\nta");
    expect(selectedText(model, { ...start, anchor: end })).toBe("bc\n🍅new\nta");
    expect(selectedText(model, { ...start, anchor: start })).toBe("");
  }
});

test("Go to Line checks the rendered rows even when the modified model is short", () => {
  const text = "\tfirst\nsecond\nlast";
  const source = { text, starts: lineStarts(text) };
  const patch = "@@ -1,2053 +1,3 @@\n \tfirst\n" + "-deleted\n".repeat(2050) + " second\n last\n";
  for (const split of [false, true]) {
    const rows = withContext(parsePatch(patch, split).rows, text, split)!;
    expect(rows.length).toBe(2053);
    const visible = modifiedLines(rows.slice(0, 2000), split);
    expect(diffDestination("1#5", source, visible, 4).target).toEqual({ line: 1, column: 2 });
    expect(diffDestination("9999", source, visible, 4)).toEqual({
      hint: "Line unavailable in this preview",
    });
    expect(diffDestination("9999", source, modifiedLines(rows, split), 4).target).toEqual({
      line: 3,
      column: 1,
    });
  }
});

test("two visual lines can share one soft-break column", () => {
  for (const [columns, targets] of [
    [70, [4, 8, 78]],
    [34, [4, 8, 42, 76, 108]],
  ] as const) {
    let point: Target = { line: 48, column: 5 };
    for (const column of targets) {
      point = movePosition(lines, point, "ArrowDown", columns)!;
      expect([point.line, point.column]).toEqual([49, column]);
    }
    expect(movePosition(lines, point, "ArrowDown", columns)).toMatchObject({ line: 50, column: 5 });
    const end = movePosition(lines, { line: 49, column: 1 }, "End", columns)!;
    expect(end).toMatchObject({ column: 4, wrapEnd: true });
    expect(movePosition(lines, end, "End", columns)?.column).toBe(108);
  }
});

test("Up and Down count a fullwidth yen sign and an emoji as two cells each, like the editor", () => {
  const model = [
    { line: 1, text: "ab￥🍅cd" },
    { line: 2, text: "0123456789" },
  ];
  // Cell 5 is the middle of the emoji. The caret lands in front of it.
  expect(movePosition(model, { line: 2, column: 6 }, "ArrowUp", 70)).toMatchObject({
    line: 1,
    column: 4,
    preferred: 5,
  });
  expect(movePosition(model, { line: 1, column: 6 }, "ArrowDown", 70)).toMatchObject({
    line: 2,
    column: 7,
    preferred: 6,
  });
  // Wrapping has its own cell count. Fullwidth signs take two there as well.
  expect(wrapLine("￦".repeat(8), 12).breaks).toEqual([6]);
  expect(wrapLine("ab" + "￥".repeat(4), 12).breaks).toEqual([]);
});

test("UTF-16 navigation keeps graphemes intact and status counts code points", () => {
  const text = "a🍅e\u0301";
  const model = [{ line: 1, text }];
  expect(modelOffset(text, 2)).toBe(1);
  expect(modelOffset(text, 99)).toBe(text.length);
  expect(movePosition(model, { line: 1, column: 2 }, "ArrowRight", 0)?.column).toBe(4);
  expect(movePosition(model, { line: 1, column: 6 }, "ArrowLeft", 0)?.column).toBe(4);
  expect(footerColumn(lines[3].text, 18)).toBe(17);
});
