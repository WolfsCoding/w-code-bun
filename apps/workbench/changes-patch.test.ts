import { expect, test } from "bun:test";
import { parsePatch, rangeChanges } from "./changes-patch";

const patch = [
  "diff --git a/file b/file",
  "--- a/file",
  "+++ b/file",
  "@@ -8,3 +8,4 @@ context",
  " one",
  "-old",
  "+new",
  "+++literal",
  " three",
  "@@ -22 +23,0 @@",
  "-gone",
  "\\ No newline at end of file",
].join("\n");

test("stacked patches count content and restart line numbers at each hunk", () => {
  const { rows, added, removed } = parsePatch(patch, false);
  expect([added, removed]).toEqual([2, 2]);
  expect(rows[4].left).toEqual({
    sign: "+",
    next: 10,
    text: "++literal",
    change: { hunk: 0, index: 2 },
  });
  expect(rows[5].left).toEqual({ sign: " ", old: 10, next: 11, text: "three" });
  expect(rows[7].left?.old).toBe(22);
  expect(rows[7].left?.change).toEqual({ hunk: 1, index: 0 });
  expect(rows[8].left?.change).toBeUndefined();
  expect(rows.at(-1)?.hunk).toContain("No newline");
});
test("split patches align unequal runs and preserve rename metadata", () => {
  const { rows } = parsePatch(patch, true);
  expect([rows[2].left?.text, rows[2].right?.text]).toEqual(["old", "new"]);
  expect(rows[3].left).toBeUndefined();
  expect(rows[3].right?.text).toBe("++literal");
  expect(rows[2].left?.change).toEqual({ hunk: 0, index: 0 });
  expect(rows[2].right?.change).toEqual({ hunk: 0, index: 1 });
  expect(rows[3].right?.change).toEqual({ hunk: 0, index: 2 });
  expect(rows[4].left?.text).toBe(rows[4].right?.text);
  expect(parsePatch("similarity index 100%\nrename from a\nrename to b", true).metadata).toEqual([
    "rename from a",
    "rename to b",
  ]);
});

test("ranges use displayed rows across hunks without confusing equal ordinals", () => {
  const changes = "@@ -1,2 +1,2 @@\n-a\n-b\n+A\n+B\n@@ -12 +12 @@\n-old\n+new\n";
  const { rows } = parsePatch(changes, true);
  const p = (hunk: number, index: number) => ({ hunk, index });
  expect(rangeChanges(rows, p(0, 1), p(0, 3))).toEqual([p(0, 1), p(0, 3)]);
  expect(rangeChanges(rows, p(0, 3), p(0, 2))).toEqual([p(0, 2), p(0, 3)]);
  expect(rangeChanges(rows, p(1, 0), p(1, 1))).toEqual([p(1, 0), p(1, 1)]);
  expect(rangeChanges(rows, p(0, 3), p(1, 1))).toEqual([p(0, 3), p(1, 1)]);
  expect(rangeChanges(rows, p(1, 1), p(0, 1))).toEqual([p(0, 1), p(0, 3), p(1, 0), p(1, 1)]);
  expect(rangeChanges(parsePatch(changes, false).rows, p(1, 0), p(0, 2))).toEqual([
    p(0, 2),
    p(0, 3),
    p(1, 0),
  ]);
});
