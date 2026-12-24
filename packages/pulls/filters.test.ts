import { expect, test } from "bun:test";
import { checkFilters, qualifiers } from "./filters";
import { defaults, type PullFilters } from "./model";

test("filters become words of GitHub's search", () => {
  const words = (filters: Partial<PullFilters>) =>
    qualifiers({ ...defaults, ...filters }).filter(Boolean);
  expect(words({})).toEqual([]);
  expect(
    words({ author: "kai", label: "needs tests", drafts: "hide", review: "none", checks: "failure" }),
  ).toEqual(["author:kai", 'label:"needs tests"', "draft:false", "review:none", "status:failure"]);
  expect(words({ author: "renovate[bot]", drafts: "only" })).toEqual([
    "author:app/renovate",
    "draft:true",
  ]);
});
test("a filter cannot bring other words into the search", () => {
  const check = (filters: object) => () => checkFilters({ ...defaults, ...filters } as PullFilters);
  expect(check({ author: "renovate[bot]", label: "good first issue" })).not.toThrow();
  for (const filters of [
    { author: "kai repo:other/one" },
    { label: 'bug" repo:other/one "' },
    { label: 5 },
    { review: "approved repo:other/one" },
    { state: "toString" },
    { search: undefined },
  ])
    expect(check(filters)).toThrow("Invalid pull request filters.");
  expect(() => checkFilters(undefined as unknown as PullFilters)).toThrow("Invalid pull request");
});
