import { expect, test } from "bun:test";
import { parsePatch } from "./patch";
import { textPatch } from "../../../packages/workspace/textPatch";

const shown = (patch: string) =>
  parsePatch(patch, false).rows.map(({ left, hunk }) => hunk ?? left!.sign + left!.text);

test("shows an edit with three lines around it, or with the whole file", () => {
  const before = "1\n2\n3\n4\n5\n6\n7\n8\n9\n";
  const after = before.replace("5", "five");
  expect(shown(textPatch("a.txt", before, after))).toEqual([
    "@@ -2,7 +2,7 @@",
    ..." 2, 3, 4,-5,+five, 6, 7, 8".split(","),
  ]);
  expect(shown(textPatch("a.txt", before, after, Infinity))).toHaveLength(11);
});

test("numbers the lines of a created and a deleted file from one", () => {
  const created = parsePatch(textPatch("a.txt", null, "one\ntwo\n"), false);
  expect(created.rows[0].hunk).toBe("@@ -0,0 +1,2 @@");
  expect(created.rows[1].left?.next).toBe(1);
  expect(created.metadata).toEqual(["new file mode 100644"]);
  const deleted = parsePatch(textPatch("a.txt", "one\ntwo", null), false);
  expect([deleted.added, deleted.removed]).toEqual([0, 2]);
  expect(deleted.metadata).toEqual(["deleted file mode 100644"]);
});

test("an empty file that was created has no lines and says so", () => {
  const { rows, metadata } = parsePatch(textPatch("a.txt", null, ""), false);
  expect(rows).toEqual([]);
  expect(metadata).toEqual(["new file mode 100644"]);
});

test("a rewrite past the limit replaces every line", () => {
  const lines = (word: string) => Array.from({ length: 6000 }, (_, i) => word + i).join("\n");
  const patch = textPatch("a.txt", lines("old"), lines("new") + "\n");
  const { rows, added, removed } = parsePatch(patch, false);
  expect(rows[0].hunk).toBe("@@ -1,6000 +1,6000 @@");
  expect([added, removed]).toEqual([6000, 6000]);
  expect(patch.split("\\ No newline").length).toBe(2);
});
