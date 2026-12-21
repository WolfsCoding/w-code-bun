import { expect, test } from "bun:test";
import { inlineChanges } from "./changes-inline";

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
