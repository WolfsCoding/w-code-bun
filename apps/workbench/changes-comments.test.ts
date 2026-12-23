import { expect, test } from "bun:test";
import { attachmentLabel, attachmentPrompt } from "./chat/attachments";
import { anchorOf, commentAttachment, commentRange, rowOf } from "./changes-comments";
import { parsePatch } from "./changes-patch";

const patch = `diff --git a/a.ts b/a.ts
--- a/a.ts
+++ b/a.ts
@@ -1,5 +1,5 @@
 one
-two
-three
+TWO
+THREE
 four
@@ -20,2 +20,3 @@
 twenty
+new
`;
const side = (side: "old" | "new", line: number) => ({ side, line });

test("a comment quotes the lines it covers like Git, in either layout and direction", () => {
  const stacked = parsePatch(patch, false).rows;
  const split = parsePatch(patch, true).rows;
  const all = " one\n-two\n-three\n+TWO\n+THREE\n four";
  expect(commentRange(stacked, side("new", 1), side("new", 4), false)?.excerpt).toBe(all);
  expect(commentRange(stacked, side("new", 4), side("new", 1), false)).toEqual({
    start: side("new", 1),
    end: side("new", 4),
    excerpt: all,
  });
  // One column of the split view covers that column only.
  expect(commentRange(split, side("new", 1), side("new", 4), true)?.excerpt).toBe(
    " one\n+TWO\n+THREE\n four",
  );
  expect(commentRange(split, side("old", 1), side("old", 3), true)?.excerpt).toBe(" one\n-two\n-three");
  expect(commentRange(split, side("old", 1), side("new", 4), true)?.excerpt).toBe(all);
  // The heading of the next hunk is not code.
  expect(commentRange(stacked, side("new", 4), side("new", 21), false)?.excerpt).toBe(
    " four\n twenty\n+new",
  );
  expect(commentRange(stacked, side("new", 4), side("new", 90), false)).toBeUndefined();
});

test("a line is found again by its number and side", () => {
  for (const layout of [false, true]) {
    const { rows } = parsePatch(patch, layout);
    for (const row of rows)
      for (const column of layout ? (["left", "right"] as const) : [undefined]) {
        const line = column === "right" ? row.right : row.left;
        if (line) expect(rowOf(rows, anchorOf(line, column)!)).toBe(rows.indexOf(row));
      }
  }
});

test("the agent reads the file, the lines, the code and the comment", () => {
  const comment = {
    path: "src/a.ts",
    start: side("new", 2),
    end: side("new", 3),
    excerpt: "+TWO\n+a ``` fence",
    text: " Why capitals? ",
  };
  const attachment = commentAttachment(comment, "Working Tree");
  expect(attachmentPrompt(attachment)).toBe(
    "Comment on src/a.ts:2-3\nDiff: Working Tree\n````diff\n+TWO\n+a ``` fence\n````\nWhy capitals?",
  );
  expect(attachmentLabel(attachment)).toBe("src/a.ts:2-3: Why capitals?");
  expect(
    commentAttachment({ ...comment, start: side("old", 2), end: side("old", 2) }, "main").name,
  ).toBe("src/a.ts:2 (removed)");
});
