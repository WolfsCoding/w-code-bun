import { expect, test } from "bun:test";
import { applyEdits, editFile } from "./edits";
import { caret } from "./model";

test("edits made for one text apply together and carry the selection along", () => {
  const text = "one two three";
  const change = applyEdits(
    text,
    [
      { start: 8, end: 13, text: "3" },
      { start: 0, end: 3, text: "first" },
    ],
    { start: 4, end: 13 },
  )!;
  expect(change.text).toBe("first two 3");
  expect(change.selection).toEqual({ start: 6, end: 11 });
  expect([...change.replacements!]).toEqual([0, 3, 5, 8, 5, 1]);
  // A caret where text is inserted ends up after it, like a caret that typed it.
  expect(applyEdits("ab", [{ start: 1, end: 1, text: "--" }], caret(1))!.selection).toEqual(caret(3));
  expect(applyEdits("ab", [{ start: 2, end: 2, text: "!" }], caret(0))!.selection).toEqual(caret(0));
});

test("edits that overlap or reach past the text are refused", () => {
  const overlap = [
    { start: 0, end: 3, text: "a" },
    { start: 2, end: 4, text: "b" },
  ];
  expect(applyEdits("abcdef", overlap, caret(0))).toBeUndefined();
  expect(applyEdits("abc", [{ start: 1, end: 9, text: "" }], caret(0))).toBeUndefined();
});

test("a file's edits count a line break as one character and keep the breaks of the file", () => {
  const edits = [{ start: 4, end: 7, text: "four", expect: "two" }];
  expect(editFile("one\ntwo\n", edits)).toBe("one\nfour\n");
  expect(editFile("one\r\ntwo\r\n", edits)).toBe("one\r\nfour\r\n");
  expect(editFile("one\ntoo\n", edits)).toBeUndefined();
  // Counted as the file writes its breaks, the same name would be found one word early.
  const name = [{ start: 9, end: 13, text: "leaf", expect: "node" }];
  expect(editFile("a\r\nb\r\nnode.node\r\n", name)).toBe("a\r\nb\r\nnode.leaf\r\n");
});
