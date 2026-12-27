import { expect, test } from "bun:test";
import { inlineChanges, lineMappings } from "./inline";

// Expected values come from W Code's own diff computer on the same lines.
function marks(before: string[], after: string[], trim = false, tail = true) {
  return inlineChanges(before, after, trim, tail).map((side, s) =>
    side.map((spans, i) =>
      spans.map(({ start, end }) => (start === end ? start : (s ? after : before)[i].slice(start, end))),
    ),
  );
}

test("inline changes mark the characters W Code marks, with an empty mark where only the other side has text", () => {
  expect(marks(["    const item045 = 45;"], ["    const item045 = 450;"], true)).toEqual([
    [[22]],
    [["0"]],
  ]);
  expect(marks(["limit = 10"], ["limit = 20"])).toEqual([[["10"]], [["20"]]]);
  expect(marks(["tag.lower()"], ["tag.trim().lower()"])).toEqual([[[4]], [["trim()."]]]);
  expect(marks(["a  b"], ["a b"])).toEqual([[[" "]], [[1]]]);
  expect(marks(["\t  two"], ["  two "])).toEqual([[["\t", 6]], [[0, " "]]]);
});

test("inline changes leave edge whitespace out while trim whitespace is ignored", () => {
  const lines: [string[], string[]] = [
    ["  run();", "one  "],
    ["\tgo();", " one"],
  ];
  expect(marks(...lines, true)).toEqual([
    [["run"], []],
    [["go"], []],
  ]);
  expect(marks(...lines, false)).toEqual([
    [["  run"], [0, "  "]],
    [["\tgo"], [" ", 4]],
  ]);
});

test("inline changes compare a whole replaced run and never split a character", () => {
  expect(
    marks(
      ["const value = compute(alpha, beta);", "return value;"],
      ["const result = compute(alpha, gamma, beta);", "log(result);", "return result;"],
      false,
      false,
    ),
  ).toEqual([
    [
      ["value", 28],
      [0, "value"],
    ],
    [["result", " gamma,"], ["log(result);"], ["result"]],
  ]);
  expect(marks(["🍎 red + café"], ["🍏 red + ázul"])).toEqual([[["🍎", "café"]], [["🍏", "ázul"]]]);
});

test("a long line with nothing in common is marked whole instead of being compared without bound", () => {
  const [before, after] = marks(["a".repeat(7000)], ["b".repeat(7000)]);
  expect([before[0], after[0]].map((spans) => spans.map((span) => String(span).length))).toEqual([
    [7000],
    [7000],
  ]);
});

test("whole-file line ranges are W Code's: trimmed alignment, its choice among equal braces, and the end of the file", () => {
  const ranges = (a: string[], b: string[], trim: boolean) =>
    lineMappings(a, b, trim).map(({ s1, e1, s2, e2 }) => [s1, e1, s2, e2]);
  const index =
    "function run(items) {\n  for (const item of items) {\n    visit(item);\n\n    count(item);\n  }\n  return items.length;\n}\n";
  const disk =
    "function run(items) {\n  if (items) {\n    for (const item of items) {\n      visit(item);\n\n      count(item);\n    }\n  }\n  return items.size;\n}\n";
  expect(ranges(index.split("\n"), disk.split("\n"), true)).toEqual([
    [1, 1, 1, 2],
    [6, 7, 7, 9],
  ]);
  expect(ranges(index.split("\n"), disk.split("\n"), false)).toEqual([
    [1, 3, 1, 4],
    [4, 7, 5, 9],
  ]);
  expect(ranges(["a", "b"], ["a", "b", "c"], true)).toEqual([[2, 2, 2, 3]]);
  expect(ranges(["one  ", "\t  two", "x"], ["one", "  two ", "x"], true)).toEqual([]);
  expect(ranges(["let x=2", "a b"], ["let x = 2", "a\tb"], true)).toEqual([]);
  expect(ranges(["let x=2"], ["let x = 2"], false)).toEqual([[0, 1, 0, 1]]);
  expect(ranges([""], ["  "], true)).toEqual([]);
  expect(ranges(["one  ", "\t  two", "x"], ["one", "  two ", "x"], false)).toEqual([[0, 2, 0, 2]]);
  expect(ranges(["\t}", "}", "", "run"], ["}", "", "run"], true)).toEqual([[0, 1, 0, 0]]);
  expect(ranges([""], ["a", "b"], true)).toEqual([[0, 1, 0, 2]]);
});
