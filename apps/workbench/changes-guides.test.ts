import { expect, test } from "bun:test";
import { activeGuide, guideLevels } from "./changes-guides";

// The blocks are the ones W Code highlights in the same file.
const file = (pad: string) => [
  "export function total(list) {",
  pad + "let sum = 0;",
  pad + "for (const entry of list) {",
  pad + pad + "if (entry.ok) {",
  pad + pad + pad + "sum += entry.amount;",
  "",
  pad + pad + "}",
  pad + "}",
  pad + "return sum;",
  "}",
];

test("guide levels follow the indent size and blank lines take the level around them", () => {
  for (const [pad, size] of [
    ["    ", 4],
    ["\t", 4],
    ["  ", 2],
  ] as const)
    expect(guideLevels(file(pad), size)).toEqual([0, 1, 1, 2, 3, 3, 2, 1, 1, 0]);
});

test("the active guide marks the caret's block, or the block its line opens", () => {
  const levels = guideLevels(file("    "), 4);
  expect(activeGuide(levels, 5)).toEqual({ start: 5, end: 6, level: 3 });
  expect(activeGuide(levels, 3)).toEqual({ start: 4, end: 7, level: 2 });
  expect(activeGuide(levels, 1)).toEqual({ start: 2, end: 9, level: 1 });
  // A closing line marks the block it closes.
  expect(activeGuide(levels, 8)).toEqual({ start: 4, end: 7, level: 2 });
  expect(activeGuide(levels, 10)).toEqual({ start: 2, end: 9, level: 1 });
  expect(activeGuide(guideLevels(["a", "b"], 4), 1)).toBeUndefined();
});
