import { expect, test } from "bun:test";
import { largeTurnDiff } from "./textPatch";

test("automatic review counts files or the sum of inserted and deleted lines", () => {
  const added = { before: null, after: "new\n" };
  expect(largeTurnDiff([])).toBeFalse();
  expect(largeTurnDiff([added, added])).toBeFalse();
  expect(largeTurnDiff([added, added, added])).toBeTrue();
  const deleted = { before: "old\n".repeat(48), after: null };
  expect(largeTurnDiff([deleted, added])).toBeFalse();
  expect(largeTurnDiff([deleted, { ...added, after: "one\ntwo" }])).toBeTrue();
  expect(largeTurnDiff([{ before: "a\n".repeat(25), after: "b\n".repeat(25) }])).toBeTrue();
  expect(largeTurnDiff([{ before: "a\n".repeat(50), after: "a\n".repeat(49) }])).toBeFalse();
});
