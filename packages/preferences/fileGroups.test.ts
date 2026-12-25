import { expect, test } from "bun:test";
import { group, groupOf, renameGroup, ungroup, validFileGroups } from "./fileGroups";

test("a file is in one group and an empty group is gone", () => {
  const start = group({}, "Config", ["a", "b"]);
  const moved = group(start, "Locks", ["b"]);
  expect(moved).toEqual({ Config: ["a"], Locks: ["b"] });
  expect(groupOf(moved, "b")).toBe("Locks");
  expect(group(moved, "Config", ["a"])).toEqual({ Locks: ["b"], Config: ["a"] });
  expect(ungroup(moved, ["b"])).toEqual({ Config: ["a"] });
});

test("renaming to a taken name joins the groups", () => {
  const groups = { Config: ["a"], Locks: ["b"] };
  expect(renameGroup(groups, "Config", "Setup")).toEqual({ Locks: ["b"], Setup: ["a"] });
  expect(renameGroup(groups, "Config", "Locks")).toEqual({ Locks: ["b", "a"] });
  expect(renameGroup(groups, "Config", "Config")).toBe(groups);
});

test("refuses names that cannot be one part of a path", () => {
  expect(validFileGroups({ "My config": [".gitignore", "web/package.json"] })).toBeTrue();
  for (const name of ["", " a", "a/b", "a\\b", "..", "a\nb", "x".repeat(61)])
    expect(validFileGroups({ [name]: ["a"] }), name).toBeFalse();
  for (const value of [null, [], "a", { a: "b" }, { a: [1] }, { a: [""] }])
    expect(validFileGroups(value)).toBeFalse();
});
