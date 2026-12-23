import { expect, test } from "bun:test";
import type { GitEntry } from "../../packages/protocol";
import { allIncluded, changeGroups, included } from "./changes-files";

function groups(staged: GitEntry[], unstaged: GitEntry[]) {
  const { tracked, unversioned } = changeGroups({
    staged,
    unstaged,
    revision: "",
    head: "",
    ahead: 0,
    behind: 0,
  });
  const show = (files: typeof tracked) => files.map((file) => [file.path, file.status, included(file)]);
  return { tracked: show(tracked), unversioned: show(unversioned) };
}

test("lists each file once and keeps a new file unversioned until it is committed", () => {
  expect(
    groups(
      [
        { path: "both.ts", status: "M" },
        { path: "new.ts", status: "A" },
        { path: "new-edited.ts", status: "A" },
      ],
      [
        { path: "both.ts", status: "M" },
        { path: "a.ts", status: "D" },
        { path: "new-edited.ts", status: "M" },
        { path: "other.ts", status: "?" },
      ],
    ),
  ).toEqual({
    tracked: [
      ["a.ts", "D", false],
      ["both.ts", "M", "partly"],
    ],
    unversioned: [
      ["new-edited.ts", "M", "partly"],
      ["new.ts", "A", true],
      ["other.ts", "?", false],
    ],
  });
});

test("a file that left the index but not the disk is still a change", () => {
  const result = groups([{ path: "kept.ts", status: "D" }], [{ path: "kept.ts", status: "?" }]);
  expect(result.tracked).toEqual([["kept.ts", "?", "partly"]]);
  expect(result.unversioned).toEqual([]);
});

test("a group is checked, unchecked or neither", () => {
  expect(allIncluded([true, true])).toBe(true);
  expect(allIncluded([false, false])).toBe(false);
  expect(allIncluded([true, false])).toBe("partly");
  expect(allIncluded(["partly"])).toBe("partly");
});
