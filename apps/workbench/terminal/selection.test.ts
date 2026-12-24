import { expect, test } from "bun:test";
import { outputName, selectedOutput } from "./selection";

const select = (text: string, start: number, end: number) =>
  selectedOutput({
    getSelection: () => text,
    getSelectionPosition: () => ({ start: { x: 0, y: start }, end: { x: 0, y: end } }),
  });

test("drops blank lines around the selected output and counts the rows that are left", () => {
  expect(select("\r\n\r\n  one\r\n\r\ntwo\r\n", 4, 9)).toEqual({ text: "  one\n\ntwo", from: 7, to: 9 });
  expect(select("one", 0, 0)).toEqual({ text: "one", from: 1, to: 1 });
  expect(select(" \r\n ", 0, 1)).toBeUndefined();
  expect(
    selectedOutput({ getSelection: () => "", getSelectionPosition: () => undefined }),
  ).toBeUndefined();
});

test("names the terminal and its rows", () => {
  expect(outputName("Local", { text: "a", from: 3, to: 3 })).toBe("Terminal Local line 3.txt");
  expect(outputName("Local (2)", { text: "a", from: 3, to: 12 })).toBe(
    "Terminal Local (2) lines 3-12.txt",
  );
});
