import { expect, test } from "bun:test";
import { quickOpenCases, quickOpenRecent as recent } from "../../../scripts/checks/app/navigation";
import { filePicks, splitRange } from "./quickOpen";

// The non-ignored files of the shared fixture, as W Code's file search returned them.
const files = [
  ".gitignore",
  "README.md",
  "tsconfig.json",
  "docs/searching.md",
  "src/project.ts",
  "src/search.ts",
  "src/searchIndex.ts",
  "src/components/ProjectCard.tsx",
  "src/components/SearchBar.tsx",
  "src/utils/searchHelpers.ts",
  "src/utils/strings.ts",
  "test/search.test.ts",
];

function rows(query: string) {
  return filePicks(query, recent, files).map((p) => (p.section === "file results" ? "|" : "") + p.label);
}

test.each(quickOpenCases)("%p ranks like W Code", (query, expected) => {
  expect(rows(query)).toEqual(expected);
});

test("highlights match W Code for name, fuzzy and path queries", () => {
  const text = (label: string, m?: { start: number; end: number }[]) =>
    (m ?? []).map(({ start, end }) => label.slice(start, end));
  const pick = (query: string, label: string) => {
    const p = filePicks(query, recent, files).find((p) => p.label === label)!;
    return [text(p.label, p.labelMatch), text(p.description ?? "", p.descriptionMatch)];
  };
  expect(pick("srch", "SearchBar.tsx")).toEqual([["S", "rch"], []]);
  expect(pick("sbar", "SearchBar.tsx")).toEqual([["S", "Bar"], []]);
  expect(pick("pc", "SearchBar.tsx")).toEqual([["c"], ["p"]]);
  expect(pick("utils/s", "strings.ts")).toEqual([["s"], ["utils"]]);
  expect(pick("read", "searchIndex.ts")).toEqual([["ea", "d"], ["r"]]);
  expect(pick("search.ts:12", "search.test.ts")).toEqual([["search.t", "s"], []]);
  expect(pick("ts", "tsconfig.json")).toEqual([["ts"], []]);
});

test("ignored files and unknown names have no picks, root files have no folder", () => {
  expect(filePicks("local", recent, files)).toEqual([]);
  expect(filePicks("README", recent, files)[0].description).toBeUndefined();
});

test("line and column suffixes", () => {
  expect(splitRange("search.ts:12")).toEqual({
    filter: "search.ts",
    range: { line: 12, column: undefined },
  });
  expect(splitRange("search:20:7")).toEqual({ filter: "search", range: { line: 20, column: 7 } });
  expect(splitRange("search#20,7")).toEqual({ filter: "search", range: { line: 20, column: 7 } });
  expect(splitRange("search:")).toEqual({ filter: "search", range: { line: 1 } });
  expect(splitRange("search")).toEqual({ filter: "search" });
});
