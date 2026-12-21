import { expect, test } from "bun:test";
import { footerColumn, modelOffset, modifiedLines, movePosition, type Target } from "./changes-keys";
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
  expect(movePosition(lines, point, "ArrowRight", 70, true)).toBeUndefined();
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

test("UTF-16 navigation keeps graphemes intact and status counts code points", () => {
  const text = "a🍅e\u0301";
  const model = [{ line: 1, text }];
  expect(modelOffset(text, 2)).toBe(1);
  expect(modelOffset(text, 99)).toBe(text.length);
  expect(movePosition(model, { line: 1, column: 2 }, "ArrowRight", 0)?.column).toBe(4);
  expect(movePosition(model, { line: 1, column: 6 }, "ArrowLeft", 0)?.column).toBe(4);
  expect(footerColumn(lines[3].text, 18)).toBe(17);
});
