import { expect, test } from "bun:test";
import {
  afterStage,
  automaticLayout,
  caretScrollDelta,
  firstChangeRange,
  gutterDigits,
  revealOffset,
  trackPosition,
} from "./changes-layout";
import { parsePatch } from "./changes-patch";

test("sparse previews reserve model digits before later hunks appear", () => {
  const first = "@@ -45 +45 @@\n-before\n+after\n";
  const last = "@@ -1100 +1100 @@\n-old\n+new\n";
  for (const split of [false, true]) {
    for (const patch of [first, first + last]) {
      const { rows, added, removed } = parsePatch(patch, split);
      expect(gutterDigits(rows, split, added, removed, 1200)).toEqual({ original: 4, modified: 4 });
    }
    const { rows } = parsePatch(first, split);
    expect(gutterDigits(rows, split, 2, 1, 1000)).toEqual({ original: 3, modified: 4 });
    expect(gutterDigits(rows, split, 1, 2, 999)).toEqual({ original: 4, modified: 3 });
    expect(gutterDigits(rows, split, 1, 1)).toEqual({ original: 3, modified: 3 });
    const tail = parsePatch("@@ -12345 +980 @@\n-a\n+b\n", split);
    expect(gutterDigits(tail.rows, split, 1, 1)).toEqual({ original: 5, modified: 3 });
  }
});

test("the first modified range ends at the next line, including pure deletions", () => {
  for (const split of [false, true]) {
    for (const change of ["-before\n", "+after\n", "-before\n+after\n+another\n"]) {
      const { rows } = parsePatch("@@ -1,3 +1,3 @@\n one\n" + change + " survivor\n+later\n", split);
      const range = firstChangeRange(rows, split)!;
      const modified = (i: number) => (split ? rows[i].right : rows[i].left);
      expect(modified(range.active)?.text).toBe(change.includes("+") ? "after" : "survivor");
      expect(modified(range.end)?.text).toBe("survivor");
    }
  }
  expect(firstChangeRange([], true)).toBeUndefined();
});

test("initial navigation centers the rendered modified range and clamps near the top", () => {
  expect(revealOffset(306, 306, 18, 709)).toBe(0);
  expect(revealOffset(396, 396, 18, 709)).toBe(50);
  expect(revealOffset(612, 612, 18, 709)).toBe(266);
  expect(revealOffset(612, 612, 18, 609)).toBe(316);
  expect(revealOffset(270, 576, 18, 709)).toBe(77);
  expect(revealOffset(270, 1000, 18, 709)).toBe(270);
});

test("Go to Line centers a single caret with the same rounding as the initial reveal", () => {
  for (const height of [708, 709, 710]) {
    const scroll = 473;
    const delta = caretScrollDelta(810 - scroll, 18, height, 35, true);
    expect(scroll + delta).toBe(revealOffset(810, 810, 18, height));
  }
  expect(caretScrollDelta(810, 18, 709, 35, true)).toBe(464);
});

test("movement leaves visible lines alone and clears sticky actions even in a short view", () => {
  for (const y of [0, 7, 337, 656]) expect(caretScrollDelta(y, 18, 709, 35, false)).toBe(0);
  expect(caretScrollDelta(-1, 18, 709, 35, false)).toBe(-1);
  expect(caretScrollDelta(673, 18, 709, 35, false)).toBe(17);
  expect(caretScrollDelta(100, 18, 90, 60, true)).toBe(88);
  expect(caretScrollDelta(100, 90, 90, 35, true)).toBe(100);
});

test("staging uses the selected hunk's modified start in both layouts", () => {
  for (const split of [false, true]) {
    const { rows } = parsePatch(
      "@@ -1,2 +1,2 @@\n-before\n+after\n same\n@@ -120,2 +120,2 @@\n-old\n+new\n tail\n@@ -160,2 +160,1 @@\n-deleted\n survivor\n",
      split,
    );
    expect(afterStage(rows, split, 1)).toBe(121);
    expect(afterStage(rows, split, 2)).toBe(160);
    expect(afterStage(rows, split, 3)).toBeUndefined();
  }
});

test("the modified cursor follows surviving text and clamps to edited lines", () => {
  const before = "one\ntwo\nthree\nfour\n";
  const after = "one\nalpha\nbeta\ngamma\ntwo\nthree\nfour\n";
  const point = { line: 3, column: 5 };
  expect(trackPosition(point, before, before)).toBe(point);
  expect(trackPosition(point, before, after)).toEqual({ line: 6, column: 5 });
  expect(trackPosition({ line: 6, column: 5 }, after, before)).toEqual(point);
  expect(trackPosition(point, before, "one\ntwo\nx\nfour\n")).toEqual({ line: 3, column: 2 });
  expect(trackPosition(point, before, "")).toEqual({ line: 1, column: 1 });
});

test("isolated widths and a new comparison use the inclusive 900px breakpoint", () => {
  expect(automaticLayout(undefined, 900)).toBe("narrow");
  expect(automaticLayout("narrow", 901)).toBe("wide");
  expect(automaticLayout(undefined, 901)).toBe("wide");
});

test("a gesture started narrow keeps the wide preview inline until reset", () => {
  expect(automaticLayout("narrow", 901, 900)).toBe("temporary");
  expect(automaticLayout("wide", 1200, 860)).toBe("temporary");
  expect(automaticLayout("temporary", 1210)).toBe("temporary");
  expect(automaticLayout("temporary", 1000, 1210)).toBe("temporary");
  expect(automaticLayout("temporary", 900, 1210)).toBe("narrow");
  expect(automaticLayout("narrow", 901, 1210)).toBe("wide");
});
