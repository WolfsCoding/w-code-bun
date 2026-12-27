import { expect, test } from "bun:test";
import { refinePaths, sameListing, searchPaths } from "./paths";

test("refresh reuses rows only while names, order, types and ignore flags match", () => {
  const file = { name: "main.ts", path: "src/main.ts", directory: false };
  const folder = { name: "lib", path: "src/lib", directory: true };
  const previous = [folder, file];
  expect(sameListing(undefined, [])).toBeFalse();
  expect(sameListing([], [])).toBeTrue();
  expect(sameListing(previous, [{ ...folder }, { ...file }])).toBeTrue();
  expect(sameListing(previous, [file, folder])).toBeFalse();
  expect(sameListing(previous, [folder])).toBeFalse();
  expect(sameListing(previous, [folder, { ...file, ignored: true }])).toBeFalse();
  expect(sameListing(previous, [{ ...folder, directory: false }, file])).toBeFalse();
});

test("filter adds only matching visible cached rows, including ignored files and folders", () => {
  const hit = { name: "main.ts", path: "src/main.ts", directory: false };
  const cached = [
    { name: "src", path: "src", directory: true },
    hit,
    { name: "main.js", path: "src/main.js", directory: false, ignored: true },
    { name: "main.txt", path: "src/main.txt", directory: false },
    { name: "other.ts", path: "src/other.ts", directory: false },
  ];
  const shown = (entry: typeof hit) => entry.name !== "main.txt";
  expect(searchPaths("MAIN", [hit], [cached], shown)).toEqual(["src/main.ts", "src/main.js"]);
  expect(searchPaths("src\\", [], [cached], shown)).toEqual([
    "src/",
    "src/main.ts",
    "src/main.js",
    "src/other.ts",
  ]);
});

test("a narrower query can reuse a complete result, including where no files match", () => {
  const first = { name: "One.ts", directory: false, path: "src/One.ts" };
  const second = { name: "Two.ts", directory: false, path: "src/Two.ts" };
  const result = { needle: "src", entries: [first, second] };
  expect(refinePaths(result, " SRC/one ")).toEqual([first]);
  expect(refinePaths(result, "src/three")).toEqual([]);
  expect(refinePaths(result, "one")).toBeUndefined();
  expect(refinePaths(undefined, "src/one")).toBeUndefined();
});
