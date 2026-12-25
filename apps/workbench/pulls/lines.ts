import type { LinePlace, LineRange } from "../../../packages/pulls/model";
import { rowOf, type Anchor } from "../changes/comments";
import { parsePatch } from "../changes/patch";

export const anchorAt = ({ line, side }: LinePlace): Anchor => ({
  side: side === "left" ? "old" : "new",
  line,
});

/** Where a comment on the lines between `a` and `b` goes, or why there cannot be one. */
export function placeLines(patch: string, a: Anchor, b: Anchor): LineRange | string {
  // The order of the patch counts, not the one of the layout or of hidden whitespace.
  const { rows } = parsePatch(patch, false);
  const [from, to] = [rowOf(rows, a), rowOf(rows, b)].sort((x, y) => x - y);
  if (from < 0) return "These lines are not part of the diff.";
  if (rows.slice(from, to).some((row) => row.hunk?.startsWith("@@")))
    return "A comment covers lines of one section of the diff. Pick lines without a gap between them.";
  const place = (row: number): LinePlace => {
    const line = rows[row].left!;
    return line.sign === "-" ? { line: line.old!, side: "left" } : { line: line.next!, side: "right" };
  };
  return from === to ? place(to) : { ...place(to), start: place(from) };
}

export const lineNumbers = ({ start, line }: { start?: LinePlace; line?: number }) =>
  (start && start.line !== line ? start.line + "-" : "") + (line ?? "");
