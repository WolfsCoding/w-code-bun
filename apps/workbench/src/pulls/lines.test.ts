import { expect, test } from "bun:test";
import type { Anchor } from "../changes/comments";
import { lineNumbers, placeLines } from "./lines";

const patch = `@@ -10,4 +10,5 @@ function matches() {
-one
-two
+ONE
+TWO
+THREE
 four
 five
@@ -40,2 +41,2 @@
 forty
-gone
+here`;
const old = (line: number): Anchor => ({ side: "old", line });
const next = (line: number): Anchor => ({ side: "new", line });

test("removed lines are on the left and all others on the right, whichever column was clicked", () => {
  expect(placeLines(patch, old(11), old(11))).toEqual({ line: 11, side: "left" });
  expect(placeLines(patch, next(12), next(12))).toEqual({ line: 12, side: "right" });
  // "four" is line 12 of the old file and line 13 of the new one.
  expect(placeLines(patch, old(12), old(12))).toEqual({ line: 13, side: "right" });
});

test("several lines go from the first to the last one of the patch", () => {
  const range = { start: { line: 11, side: "left" }, line: 10, side: "right" };
  // Side by side, "ONE" is above "two". The patch has it below.
  expect(placeLines(patch, next(10), old(11))).toEqual(range as never);
  expect(placeLines(patch, old(11), next(10))).toEqual(range as never);
});

test("lines of two sections or outside the diff cannot share a comment", () => {
  expect(placeLines(patch, next(14), next(41))).toStartWith("A comment covers lines of one section");
  expect(placeLines(patch, next(14), next(30))).toStartWith("These lines are not part");
});

test("names one line or the first and the last", () => {
  expect(lineNumbers({ line: 4 })).toBe("4");
  expect(lineNumbers({ line: 4, start: { line: 2, side: "right" } })).toBe("2-4");
  expect(lineNumbers({ line: 4, start: { line: 4, side: "left" } })).toBe("4");
});
