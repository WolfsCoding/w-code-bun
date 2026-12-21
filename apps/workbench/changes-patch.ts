import { alignChanges, lineChanges } from "./lineChanges";

export type ChangePosition = { hunk: number; index: number };
export type Line = {
  old?: number;
  next?: number;
  sign: string;
  text: string;
  change?: ChangePosition;
  whole?: true;
};
export type Row = { left?: Line; right?: Line; hunk?: string; hunkIndex?: number };

// Range selection follows the displayed rows. In split mode, a range in one
// column stays in that column; crossing the divider includes both sides.
export function rangeChanges(rows: Row[], anchor: ChangePosition, target: ChangePosition) {
  const cells: { row: number; side: "left" | "right"; position: ChangePosition }[] = [];
  for (const [row, value] of rows.entries()) {
    for (const side of ["left", "right"] as const) {
      const position = value[side]?.change;
      if (position) cells.push({ row, side, position });
    }
  }
  const find = (point: ChangePosition) =>
    cells.find(({ position }) => position.hunk === point.hunk && position.index === point.index);
  const a = find(anchor);
  const b = find(target);
  if (!a || !b) return [target];
  return cells
    .filter(
      (cell) =>
        cell.row >= Math.min(a.row, b.row) &&
        cell.row <= Math.max(a.row, b.row) &&
        (a.side !== b.side || cell.side === a.side),
    )
    .map((cell) => cell.position);
}

// Only parse +/- inside a hunk. Headers, pure renames and mode-only changes have no numbered lines.
export function parsePatch(patch: string, split: boolean) {
  const rows: Row[] = [];
  let old = 0,
    next = 0,
    added = 0,
    removed = 0,
    hunkIndex = 0,
    changeIndex = 0,
    inHunk = false;
  const block: Line[] = [],
    before: Line[] = [],
    after: Line[] = [],
    metadata: string[] = [];
  function flush(note = false) {
    // W Code adds a whole-line decoration only when one side of the change
    // is empty. A newline note can separate the two halves of a replacement.
    if (!note) {
      if (block.every((line) => line.sign === block[0].sign))
        for (const line of block) line.whole = true;
      block.length = 0;
    }
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      rows.push({ left: before[i], right: after[i] });
    }
    before.length = after.length = 0;
  }
  for (const raw of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      flush();
      inHunk = true;
      changeIndex = 0;
      old = Number(header[1]);
      next = Number(header[2]);
      rows.push({ hunk: raw, hunkIndex: hunkIndex++ });
      continue;
    }
    if (raw.startsWith("diff ")) inHunk = false;
    if (!inHunk) {
      if (
        /^(?:Binary files|rename |copy |old mode|new mode|new file|deleted file|Unmerged path)/.test(raw)
      )
        metadata.push(raw);
      continue;
    }
    const sign = raw[0],
      text = raw.slice(1);
    if (sign === "-" || sign === "+") {
      // Assign the unified ordinal before pairing old and new lines for split mode.
      const line: Line = { sign, text, change: { hunk: hunkIndex - 1, index: changeIndex++ } };
      if (sign === "-") {
        line.old = old++;
        removed++;
      } else {
        line.next = next++;
        added++;
      }
      block.push(line);
      if (split) (sign === "-" ? before : after).push(line);
      else rows.push({ left: line });
    } else if (sign === " ") {
      flush();
      const line = { old: old++, next: next++, sign, text };
      // The same context text may be inside a comment on only one side.
      rows.push({ left: line, right: split ? { ...line } : undefined });
    } else if (sign === "\\") {
      flush(true);
      rows.push({ hunk: raw });
    }
  }
  flush();
  return { rows, added, removed, metadata };
}

// W Code's diff editor aligns lines by their trimmed text and never sees a
// line ending. Realign each replaced run of a full-context patch that way.
// A hidden pair becomes context without a Git ordinal, so no line action
// reaches it. `hunks` names the Git hunks that hide an edit: staging one of
// those whole would stage what is not shown. A run that hides nothing keeps
// its Git rows.
export function whitespacePreview(rows: Row[], split: boolean, show: boolean) {
  const result: Row[] = [];
  const edit = (row: Row) => row.left?.change || row.right?.change;
  const key = (lines: Line[]) => lines.map((line) => line.text.trim() + "\n").join("");
  const hunks = new Set<number>();
  let whitespace = false;
  for (let i = 0; i < rows.length;) {
    const start = i;
    const before: Line[] = [],
      after: Line[] = [];
    for (; i < rows.length && edit(rows[i]); i++) {
      const { left, right } = rows[i];
      if (left?.sign === "-") before.push(left);
      const modified = split ? right : left;
      if (modified?.sign === "+") after.push(modified);
    }
    if (i === start) i++;
    if (!before.length || !after.length) {
      result.push(...rows.slice(start, i));
      continue;
    }
    const changes = lineChanges(key(before), key(after));
    if (!changes) return;
    const at = result.length;
    let hidden = false;
    const removed: Line[] = [],
      added: Line[] = [];
    function flush() {
      const whole = !removed.length || !added.length;
      const mark = (line?: Line) => (line && whole ? { ...line, whole: true as const } : line);
      if (split)
        for (let j = 0; j < Math.max(removed.length, added.length); j++)
          result.push({ left: mark(removed[j]), right: mark(added[j]) });
      else for (const line of [...removed, ...added]) result.push({ left: mark(line) });
      removed.length = added.length = 0;
    }
    for (const { sides, changed } of alignChanges(changes, "all")) {
      const [old, next] = sides.map(({ start, count }, side) =>
        (side ? after : before).slice(start - 1, start - 1 + count),
      );
      if (changed) {
        removed.push(...old);
        added.push(...next);
        continue;
      }
      old.forEach((left, j) => {
        const right = next[j];
        if (show && left.text !== right.text) {
          removed.push(left);
          added.push(right);
          return;
        }
        flush();
        hidden = true;
        for (const line of [left, right]) if (line.change) hunks.add(line.change.hunk);
        whitespace ||= left.text !== right.text;
        const context = { sign: " ", old: left.old, next: right.next };
        result.push({
          left: { ...context, text: split ? left.text : right.text },
          right: split ? { ...context, text: right.text } : undefined,
        });
      });
    }
    flush();
    const git = rows.slice(start, i);
    const index = git.find((row) => row.hunkIndex !== undefined)?.hunkIndex;
    if (!hidden) result.splice(at, Infinity, ...git);
    else if (index !== undefined) result[at] = { ...result[at], hunkIndex: index };
  }
  if (hunks.size) return { rows: result, whitespace, plain: !result.some(edit), hunks };
}
