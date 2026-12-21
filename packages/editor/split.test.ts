import { expect, test } from "bun:test";
import { editKey } from "./commands";
import { caret, TextBuffer, type Selection } from "./model";

function command(buffer: TextBuffer, selection: Selection, key: string) {
  const change = editKey(buffer.text, selection, key, "sample.ts", buffer.indentation.unit)!;
  buffer.change(change.text, selection, change.selection, false, change.replacements);
}

for (const backward of [false, true]) {
  const direction = backward ? "backward" : "forward";
  const range = (start: number, end: number) => ({ start, end, backward });

  test("Enter above a repeated indentation keeps the " + direction + " sibling on bar", () => {
    const buffer = new TextBuffer("  foo\n  bar");
    command(buffer, caret(5), "Enter");
    expect(buffer.text).toBe("  foo\n  \n  bar");
    expect(buffer.siblingSelection(caret(6))).toEqual(caret(9));
    expect(buffer.siblingSelection(range(6, 11))).toEqual(range(9, 14));
    expect(buffer.siblingSelection(range(8, 11))).toEqual(range(11, 14));
    buffer.history();
    expect(buffer.siblingSelection(range(9, 14))).toEqual(range(6, 11));
    buffer.history(true);
    expect(buffer.siblingSelection(range(6, 11))).toEqual(range(9, 14));
  });

  test("native deletion and paste in repeated text preserve " + direction + " endpoints", () => {
    for (const before of [caret(3), caret(2)]) {
      const buffer = new TextBuffer("abbbb");
      buffer.change("abbb", before, caret(2));
      expect(buffer.siblingSelection(caret(3))).toEqual(caret(2));
      expect(buffer.siblingSelection(range(3, 5))).toEqual(range(2, 4));
      buffer.history();
      // Undo reinserts at the left edge, growing a selection but moving a caret.
      expect(buffer.siblingSelection(caret(2))).toEqual(caret(3));
      expect(buffer.siblingSelection(range(2, 4))).toEqual(range(2, 5));
      buffer.history(true);
      expect(buffer.siblingSelection(range(2, 5))).toEqual(range(2, 4));
    }
    const buffer = new TextBuffer("abbbb");
    buffer.change("abbbbbb", caret(2), caret(4));
    expect(buffer.siblingSelection(range(3, 5))).toEqual(range(5, 7));
    buffer.history();
    expect(buffer.siblingSelection(range(5, 7))).toEqual(range(3, 5));
    buffer.history(true);
    expect(buffer.siblingSelection(caret(3))).toEqual(caret(5));
  });

  test("block indentation maps each prefix around a " + direction + " selection", () => {
    const buffer = new TextBuffer("foo\n  bar\n    baz\n  qux\nend");
    command(buffer, { start: 0, end: 23 }, "Tab");
    expect(buffer.siblingSelection(caret(6))).toEqual(caret(10));
    expect(buffer.siblingSelection(range(6, 9))).toEqual(range(8, 13));
    buffer.history();
    expect(buffer.siblingSelection(range(8, 13))).toEqual(range(6, 9));
    buffer.history(true);
    expect(buffer.siblingSelection(range(6, 9))).toEqual(range(8, 13));
  });
}

test("line operations distinguish the original and the copy", () => {
  for (const [key, moved] of [
    ["copyUp", 5],
    ["copyDown", 9],
    ["up", 1],
    ["down", 12],
  ] as const) {
    const buffer = new TextBuffer("top\nabc\nbottom");
    command(buffer, caret(6), key);
    expect(buffer.siblingSelection(caret(5))).toEqual(caret(moved));
    buffer.history();
    expect(buffer.siblingSelection(caret(moved))).toEqual(caret(5));
    buffer.history(true);
    expect(buffer.siblingSelection(caret(5))).toEqual(caret(moved));
  }
  const buffer = new TextBuffer("top\nabc\nabc\nend");
  command(buffer, caret(6), "deleteLine");
  expect(buffer.siblingSelection(caret(8))).toEqual(caret(4));
});

test("line comments align to the smallest indent and never grow the active selection", () => {
  // Expected values measured in live W Code (shots/editor/comment).
  for (const [text, from, to, result, start, end] of [
    ["foo\n  bar\nend", 0, 9, "// foo\n//   bar\nend", 3, 15],
    ["  foo\n    bar\n  baz", 0, 19, "  // foo\n  //   bar\n  // baz", 0, 28],
    ["foo\n\n  bar", 0, 10, "// foo\n\n//   bar", 3, 16],
    ["\tfoo\n\t\tbar", 0, 9, "\t// foo\n\t// \tbar", 0, 15],
    ["// foo\n//   bar", 0, 15, "foo\n  bar", 0, 9],
    ["  foo\n    bar", 3, 3, "  // foo\n    bar", 6, 6],
  ] as const) {
    const buffer = new TextBuffer(text, "sample.ts");
    const { unit, tabSize } = buffer.indentation;
    const change = editKey(text, { start: from, end: to }, "comment", "sample.ts", unit, tabSize)!;
    expect([change.text, change.selection.start, change.selection.end]).toEqual([result, start, end]);
    buffer.change(change.text, { start: from, end: to }, change.selection, false, change.replacements);
    const bar = text.indexOf("bar");
    expect(buffer.siblingSelection({ start: bar, end: bar + 3, backward: true })).toEqual({
      start: result.indexOf("bar"),
      end: result.indexOf("bar") + 3,
      backward: true,
    });
  }
});
