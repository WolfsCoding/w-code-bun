import { expect, test } from "bun:test";
import { isTestFile } from "./testFiles";

test("finds the files that only serve tests", () => {
  for (const path of [
    "src/search.test.ts",
    "src/Button.stories.tsx",
    "tests/search.ts",
    "pkg/search_test.go",
    "test_search.py",
    "app/src/FooTest.java",
    "src/__snapshots__/search.txt",
    "src/MockClock.ts",
    "scripts/fixtures/page.ts",
  ])
    expect([path, isTestFile(path)]).toEqual([path, true]);
});

test("leaves other files alone", () => {
  for (const path of [
    "src/search.ts",
    "src/Latest.java",
    "src/Mockup.ts",
    "src/contest.ts",
    "docs/testing.md",
    "tests/bun.lock",
    "src/latest/index.ts",
  ])
    expect([path, isTestFile(path)]).toEqual([path, false]);
});
