import { expect, test } from "bun:test";
import { resolveGoTo, selectedCharacters, statusColumn } from "./goto";
import { caret, detectEol, lineStarts, modelText, TextBuffer } from "./model";

const text = "one\r\n\tline 2\r\n🍅x\r\n";
const source = { text, starts: lineStarts(text) };
const go = (query: string) => resolveGoTo(query, source, 4).target;

test("mixed endings use the majority for navigation and edits, preserving the original on undo", () => {
  expect(detectEol("single line", false)).toBe("\n");
  expect(detectEol("single line", true)).toBe("\r\n");
  expect(detectEol("", true)).toBe("\r\n");
  expect(detectEol("a\n", true)).toBe("\n");
  expect(detectEol("a\r\nb\n")).toBe("\n");
  expect(detectEol("a\rb\rc\n")).toBe("\r\n");
  for (const [raw, eol, offset] of [
    ["a\r\nb\nc\n", "\n", 5],
    ["a\nb\r\nc\r\n", "\r\n", 7],
  ] as const) {
    const b = new TextBuffer(raw);
    expect(b.value).toBe(raw);
    expect(b.eol).toBe(eol);
    const text = modelText(b.text, b.eol);
    expect(resolveGoTo("::" + offset, { text, starts: lineStarts(text) }, 4).target).toEqual({
      line: 3,
      column: 1,
    });
    expect(selectedCharacters(b.text.slice(0, 4), b.eol)).toBe(offset - 1);
    b.change("X" + b.text, caret(0), caret(1));
    expect(b.value).toBe("X" + text);
    b.history();
    expect(b.value).toBe(raw);
    b.history(true);
    expect(b.value).toBe("X" + text);
  }
});

test("the status bar counts code points, tabs and document line endings", () => {
  expect(statusColumn("a\t🍅", 4)).toBe(6);
  expect(selectedCharacters("a\n🍅", "\r\n")).toBe(4);
  expect(selectedCharacters("a\n🍅", "\n")).toBe(3);
});

test("full documents clamp lines and accept reverse positions and visual columns", () => {
  expect(go("0")).toEqual({ line: 1, column: 1 });
  expect(go("9999")).toEqual({ line: 4, column: 1 });
  expect(go("-1")).toEqual({ line: 4, column: 1 });
  expect(go("-99:99")).toEqual({ line: 1, column: 4 });
  expect(go("2:3")).toEqual({ line: 2, column: 1 });
  expect(go("2#4")).toEqual({ line: 2, column: 2 });
  expect(go(" -3 , -5 ")).toEqual({ line: 2, column: 3 });
  expect(go("3#3")).toEqual({ line: 3, column: 3 });
  expect(go("2:")).toEqual({ line: 2, column: 1 });
  expect(go("2abc")).toEqual(go("2"));
  expect(go("+3")).toEqual(go("3"));
  expect(go("1:2:3")).toEqual(go("1:2"));
  expect(go("abc")).toBeUndefined();
  expect(resolveGoTo("", source, 4).hint).toContain("1 to 4");
});

test("one-based offsets span CRLF, clamp at the end and support reverse offsets", () => {
  expect(go("::1")).toEqual({ line: 1, column: 1 });
  expect(go("::5")).toEqual({ line: 1, column: 4 });
  expect(go("::6")).toEqual({ line: 2, column: 1 });
  expect(go("::10")).toEqual({ line: 2, column: 5 });
  expect(go("::-1")).toEqual({ line: 4, column: 1 });
  expect(go("::9999")).toEqual(go("::-1"));
  expect(go("::-9999")).toEqual(go("::1"));
});

test("a partial patch only resolves available modified lines", () => {
  const patch = { lineText: (line: number) => (line === 45 ? "\tvalue" : undefined) };
  expect(resolveGoTo("45#3", patch, 2).target).toEqual({ line: 45, column: 2 });
  for (const q of ["44", "46", "9999", "-1", "::1"])
    expect(resolveGoTo(q, patch, 2).target).toBeUndefined();
});

test("quick access hints separate visible columns from model offsets", () => {
  const hint = (value: string) => resolveGoTo(value, source, 4).hint;
  expect(hint("abc")).toBe("Type a line number to go to (from 1 to 4).");
  expect(hint("::")).toBe(`Type a character position to go to (from 1 to ${text.length}).`);
  expect(hint("2")).toBe("Press 'Enter' to go to line 2 or enter colon : to add a column number.");
  expect(hint("2:")).toBe("Press 'Enter' to go to line 2 or enter a column number (from 1 to 11).");
  expect(hint("2:3")).toEndWith("at column 3.");
  expect(go("::7")).toEqual({ line: 2, column: 2 });
  expect(hint("::7")).toEndWith("at column 5.");
  expect(hint("::10")).toEndWith("at column 8.");
  expect(hint("3:999")).toEndWith("at column 4.");
  const wide = { text: "￥a", starts: [0] };
  expect(resolveGoTo("::2", wide, 4).hint).toEndWith("at column 3.");
});
