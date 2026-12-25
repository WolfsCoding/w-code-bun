import { expect, test } from "bun:test";
import { claudeCounts, codexCounts } from "./lineCounts";

test("counts the lines of an edit in the form each agent reports it", () => {
  const patch = "--- a/x\n+++ b/x\n@@ -1,3 +1,3 @@\n same\n-old\n+new\n+++i;\n";
  expect(codexCounts("update", patch)).toEqual({ added: 2, removed: 1 });
  expect(codexCounts("update", "@@ -1 +1 @@\n-a\n+b\n")).toEqual({ added: 1, removed: 1 });
  expect(codexCounts("add", "one\ntwo\n")).toEqual({ added: 2, removed: 0 });
  expect(codexCounts("delete", "one\ntwo")).toEqual({ added: 0, removed: 2 });
  expect(codexCounts("add", "")).toEqual({ added: 0, removed: 0 });

  const structuredPatch = [{ lines: [" a", "-b", "+c", "+d"] }, { lines: ["+e"] }];
  expect(claudeCounts({ filePath: "x", structuredPatch })).toEqual({ added: 3, removed: 1 });
  expect(claudeCounts({ type: "create", content: "a\nb\n", structuredPatch: [] })).toEqual({
    added: 2,
    removed: 0,
  });
});

test("leaves out what an agent did not report", () => {
  expect(codexCounts("update", undefined)).toEqual({});
  expect(codexCounts("update", "")).toEqual({});
  expect(claudeCounts("Failed")).toEqual({});
  expect(claudeCounts({ stdout: "" })).toEqual({});
});
