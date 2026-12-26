import { expect, test } from "bun:test";
import { heightFollower } from "./frameHeight";

/** Reports `heights` 20 ms apart and returns what the frame shows. */
function follow(heights: number[]) {
  const next = heightFollower();
  return heights.map((height, index) => next(height, index * 20));
}

test("follows a page as it changes", () => {
  const opening = [300, 310, 335, 390, 460, 490, 500];
  expect(follow(opening)).toEqual(opening);
  expect(follow([200, 500, 200, 500])).toEqual([200, 500, 200, 500]);
  expect(follow([10.2, 1e9])).toEqual([11, 20000]);
});

test("holds a page that grows with its frame where it began", () => {
  const growing = Array.from({ length: 200 }, (_, index) => 300 + index * 16);
  expect(follow(growing).at(-1)).toBe(300);
  expect(Math.max(...follow(growing))).toBeLessThan(500);
});

test("holds a page that swings between two heights at the taller one", () => {
  const swinging = Array.from({ length: 60 }, (_, index) => (index % 2 ? 120 : 320));
  expect(new Set(follow(swinging).slice(8))).toEqual(new Set([320]));
});
