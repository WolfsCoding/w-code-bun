import { expect, test } from "bun:test";
import { diffTotal } from "./ChangeCounts";

test("keeps precise totals up to five digits and rounds at the next unit boundary", () => {
  expect(diffTotal(0)).toBe("0");
  expect(diffTotal(99_999)).toBe((99_999).toLocaleString());
  expect(diffTotal(100_000)).toBe("100k");
  expect(diffTotal(999_499)).toBe("999k");
  expect(diffTotal(999_500)).toBe("1m");
  expect(diffTotal(2_345_678)).toBe((2.3).toLocaleString() + "m");
  expect(diffTotal(999_500_000)).toBe("1b");
});
