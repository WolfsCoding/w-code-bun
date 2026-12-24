import { expect, test } from "bun:test";
import type { Branches } from "../../../packages/protocol";
import { branchRows, canCreate, newBranchName, typedPull, type BranchView } from "./branches";

const branch = (name: string) => ({ name, ahead: 0, behind: 0 });
const all: Branches = {
  local: ["feat/search", "main", "feat/tags", "old"].map(branch),
  remote: ["origin/main", "origin/feat/search"],
  tags: ["v1"],
  recent: ["feat/tags", "main"],
};
const view: BranchView = { favorites: [], off: [] };
function outline(query = "", options = view, toggled: string[] = []) {
  return branchRows(all, "main", query, options, new Set(toggled)).map(
    (row) =>
      "  ".repeat(row.depth) + (row.kind === "ref" ? row.label : (row.open ? "- " : "+ ") + row.label),
  );
}

test("starts with the recent branches in folders, the current one first", () => {
  expect(outline()).toEqual([
    "- Recent",
    "  main",
    "  - feat",
    "    tags",
    "+ Local",
    "+ Remote",
    "+ Tags",
  ]);
});

test("folds open and close", () => {
  expect(outline("", view, ["recent", "remote", "remote:origin/feat/"])).toEqual([
    "+ Recent",
    "+ Local",
    "- Remote",
    "  - origin",
    "    main",
    "    + feat",
    "+ Tags",
  ]);
});

test("a search opens everything that matches, with its words in any order", () => {
  expect(outline("Search feat")).toEqual([
    "- Local",
    "  - feat",
    "    search",
    "- Remote",
    "  - origin",
    "    - feat",
    "      search",
  ]);
});

test("favorites lead, and folders, recent branches and tags can be turned off", () => {
  const options: BranchView = {
    favorites: ["refs/heads/old"],
    off: ["folders", "recent", "tags"],
  };
  expect(outline("", options)).toEqual([
    "- Local",
    "  main",
    "  old",
    "  feat/search",
    "  feat/tags",
    "+ Remote",
  ]);
});

test("offers what is typed as a new branch only when the name is free", () => {
  expect(newBranchName("  fix the search ")).toBe("fix-the-search");
  expect(["main", "origin/main", "", "next"].map((name) => canCreate(all, name))).toEqual([
    false,
    false,
    false,
    true,
  ]);
});

test("reads a pull request from its number or address, and leaves branch names alone", () => {
  expect(typedPull(" #12 ")).toBe(12);
  expect(typedPull("https://github.com/northstar/orbit/pull/12")).toEqual({
    repository: "northstar/orbit",
    number: 12,
  });
  for (const name of ["12", "#0", "#fix", "feat/12", ""]) expect(typedPull(name)).toBeNull();
});
