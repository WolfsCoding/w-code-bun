import { expect, test } from "bun:test";
import { acpPatches, claudePatches, codexPatches } from "./stepPatches";

test("Codex sends hunks for an edit and the text of a new or deleted file", () => {
  const change = (type: string, diff: string) => ({ path: "/w/a.ts", kind: { type }, diff });
  const hunk = "@@ -4,1 +4,1 @@\n-left\n+right\n";
  expect(codexPatches([change("update", hunk)])).toEqual([
    { path: "/w/a.ts", status: "M", patch: hunk },
  ]);
  const [added] = codexPatches([change("add", "one\ntwo\n")]);
  expect(added.status).toBe("A");
  expect(added.patch).toEndWith("@@ -0,0 +1,2 @@\n+one\n+two\n");
  const [deleted] = codexPatches([change("delete", "one\n")]);
  expect(deleted.status).toBe("D");
  expect(deleted.patch).toEndWith("@@ -1,1 +0,0 @@\n-one\n");
  expect(codexPatches([change("update", "")])).toEqual([]);
});

test("Claude's hunks keep the line numbers of the file", () => {
  const hunk = { oldStart: 40, oldLines: 1, newStart: 40, newLines: 1, lines: ["-left", "+right"] };
  const [edit] = claudePatches({ filePath: "C:\\w\\a.ts", structuredPatch: [hunk] });
  expect(edit).toMatchObject({ path: "C:\\w\\a.ts", status: "M" });
  expect(edit.patch).toEndWith("@@ -40,1 +40,1 @@\n-left\n+right\n");
  const created = { type: "create", filePath: "/w/b.ts", content: "one\n", structuredPatch: [] };
  expect(claudePatches(created)).toMatchObject([{ path: "/w/b.ts", status: "A" }]);
  // Other tools report something else, and a failed one its error.
  for (const result of [undefined, "Error: no such file", { stdout: "ok" }, { filePath: "/w/c.ts" }])
    expect(claudePatches(result)).toEqual([]);
});

test("ACP agents send both texts of a file", () => {
  const files = acpPatches([
    { type: "content" },
    { type: "diff", path: "a.ts", oldText: "left\n", newText: "right\n" },
    { type: "diff", path: "b.ts", oldText: null, newText: "new\n" },
  ]);
  expect(files.map(({ path, status }) => status + " " + path)).toEqual(["M a.ts", "A b.ts"]);
  expect(files[0].patch).toEndWith("-left\n+right\n");
});
