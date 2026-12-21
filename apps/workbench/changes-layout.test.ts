import { expect, test } from "bun:test";
import { automaticLayout, firstChangeRange, revealOffset } from "./changes-layout";
import { parsePatch } from "./changes-patch";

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
