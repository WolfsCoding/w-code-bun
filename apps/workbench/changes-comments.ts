import type { Attachment } from "../../packages/protocol";
import type { Line, Row } from "./changes-patch";

/** A line of the old or the new file. It outlives a refresh, which numbers the rows again. */
export type Anchor = { side: "old" | "new"; line: number };
export type LineComment = { path: string; start: Anchor; end: Anchor; excerpt: string; text: string };

const LINES = 200;

/** The anchor of a line in a column of the split view, or in the stacked view. */
export const anchorOf = (line: Line, column?: "left" | "right"): Anchor | undefined => {
  const side = column === "left" || line.sign === "-" ? "old" : "new";
  const number = side === "old" ? line.old : line.next;
  return number === undefined ? undefined : { side, line: number };
};
export function rowOf(rows: readonly Row[], { side, line }: Anchor) {
  return rows.findIndex(({ left, right }) =>
    side === "old"
      ? left?.old === line && left.sign !== "+"
      : (right?.next === line && right.sign !== "-") || (left?.next === line && left.sign !== "-"),
  );
}

/** The lines from one anchor to another as a diff excerpt, or undefined when either is not shown. */
export function commentRange(rows: readonly Row[], a: Anchor, b: Anchor, split: boolean) {
  const [from, to] = [rowOf(rows, a), rowOf(rows, b)];
  if (from < 0 || to < 0) return;
  const [start, end] = from <= to ? [a, b] : [b, a];
  const only = split && a.side === b.side ? a.side : undefined;
  const lines: string[] = [];
  // A run of changed rows reads like Git writes it: what was removed, then what was added.
  let added: string[] = [];
  const flush = () => {
    lines.push(...added);
    added = [];
  };
  for (const { left, right, hunk } of rows.slice(Math.min(from, to), Math.max(from, to) + 1)) {
    if (hunk) continue;
    const shown = split
      ? [only === "new" ? undefined : left, only === "old" ? undefined : right]
      : [left];
    for (const [column, line] of shown.entries()) {
      if (!line) continue;
      if (line.sign === "+") added.push("+" + line.text);
      else if (line.sign === "-") lines.push("-" + line.text);
      // An unchanged line is in both columns.
      else if (!column || !shown[0]) {
        flush();
        lines.push(" " + line.text);
      }
    }
  }
  flush();
  const cut = lines.length > LINES ? [...lines.slice(0, LINES), "…"] : lines;
  return { start, end, excerpt: cut.join("\n") };
}

export function commentLabel({ start, end }: Pick<LineComment, "start" | "end">) {
  const old = start.side === "old" && end.side === "old" ? " (removed)" : "";
  return (start.line === end.line ? start.line : start.line + "-" + end.line) + old;
}

/** The comment as an attachment of the next message. `source` names the diff it was made in. */
export function commentAttachment(comment: LineComment, source: string): Attachment {
  const longest = Math.max(2, ...(comment.excerpt.match(/`+/g) ?? []).map((run) => run.length));
  const fence = "`".repeat(longest + 1);
  return {
    name: comment.path + ":" + commentLabel(comment),
    text: `Diff: ${source}\n${fence}diff\n${comment.excerpt}\n${fence}`,
    comment: comment.text.trim(),
  };
}
