import { expect, test } from "bun:test";
import { refinePaths } from "./paths";

test("a narrower query can reuse a complete result, including where no files match", () => {
  const first = { name: "One.ts", directory: false, path: "src/One.ts" };
  const second = { name: "Two.ts", directory: false, path: "src/Two.ts" };
  const result = { needle: "src", entries: [first, second] };
  expect(refinePaths(result, " SRC/one ")).toEqual([first]);
  expect(refinePaths(result, "src/three")).toEqual([]);
  expect(refinePaths(result, "one")).toBeUndefined();
  expect(refinePaths(undefined, "src/one")).toBeUndefined();
});
