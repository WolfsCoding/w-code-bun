import { expect, test } from "bun:test";
import { resolveGoTo, selectedCharacters, statusColumn } from "./goto";
import { lineStarts } from "./model";

const text = "one\r\n\tline 2\r\n🍅x\r\n";
const source = { text, starts: lineStarts(text) };
const go = (query: string) => resolveGoTo(query, source, 4).target;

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
