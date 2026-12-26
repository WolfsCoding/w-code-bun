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
    "packages/parser/test.js",
    "src/Spec.TSX",
    "src/test-fixtures.ts",
    "src/session/tests.rs",
    "store/user_mock.go",
    "Shop.Api.IntegrationTests/Orders.cs",
    "Snapshots/Order.verified.txt",
    "ShopUITests/Login.swift",
    "app/src/androidTest/kotlin/Login.kt",
    "clang/unittests/Format/FormatTestComments.cpp",
    "src/host/ut_host/SearchTests.cpp",
    "base/file_unittest.cc",
    "features/login.feature",
    "scripts/Build.Tests.ps1",
    "main.tftest.hcl",
    "cli/run.bats",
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
    "docs/API_SPEC.md",
    "scripts/test.json",
    "src/speedTest/index.ts",
    "Source/WebCore/svg/SVGTests.cpp",
    "unittests/README.md",
    "Order.Approved.cs",
    "tests/go.sum",
    "tests/user_pb2.py",
  ])
    expect([path, isTestFile(path)]).toEqual([path, false]);
});
