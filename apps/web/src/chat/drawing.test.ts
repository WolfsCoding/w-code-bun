import { expect, test } from "bun:test";
import { arrowPath, strokePath } from "./drawing";

test("a stroke bends at the points between its ends", () => {
  expect(strokePath([{ x: 0, y: 0 }])).toBe("M 0 0 L 0 0");
  expect(
    strokePath([
      { x: 0, y: 0 },
      { x: 10, y: 0 },
      { x: 10, y: 10 },
    ]),
  ).toBe("M 0 0 Q 10 0 10 5 L 10 10");
});

test("an arrow ends at the edge of the picture, and a click draws none", () => {
  const picture = { width: 100, height: 50 };
  expect(arrowPath({ x: 50, y: 25 }, { x: 150, y: 25 }, 4, picture)).toStartWith("M 50 25 L 100 25 M ");
  expect(arrowPath({ x: 50, y: 25 }, { x: 50, y: -25 }, 4, picture)).toStartWith("M 50 25 L 50 0 M ");
  expect(arrowPath({ x: 50, y: 25 }, { x: 51, y: 26 }, 4, picture)).toBe("");
});
