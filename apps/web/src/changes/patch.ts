import { allWork, lineMappings, type Work } from "./inline";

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

// W Code's diff editor compares the whole file by trimmed lines and never
// sees a line ending. Show a full-context patch the way it does. Actions stay
// Git's: a shown line has a Git ordinal only when Git changed that same line
// on that side. `hunks` names the Git hunks whose shown lines are not exactly
// their Git change lines, true where one of them is hidden. Staging such a
// hunk whole would stage something else than is shown.
export function whitespacePreview(rows: Row[], split: boolean, show: boolean, work?: Work) {
  const old: Line[] = [],
    next: Line[] = [];
  for (const row of rows) {
    if (row.hunk) return;
    if (row.left?.old !== undefined) old.push(row.left);
    const line = split ? row.right : row.left;
    if (line?.next !== undefined) next.push(line);
  }
  if (!old.length || !next.length) return;
  const text = (line: Line) => line.text;
  const changes = lineMappings(old.map(text), next.map(text), !show, work);
  const result: Row[] = [];
  const hunks = new Map<number, boolean>(),
    placed = new Set<number>();
  let whitespace = false,
    extra = false;
  function push(row: Row, git: (Line | undefined)[]) {
    const index = git.find((line) => line?.change && !placed.has(line.change.hunk))?.change?.hunk;
    if (index !== undefined) placed.add(index);
    result.push(index === undefined ? row : { ...row, hunkIndex: index });
  }
  let a = 0,
    b = 0;
  function unchanged(end: number) {
    for (; a < end; a++, b++) {
      const left = old[a],
        right = next[b];
      for (const line of [left, right]) if (line.change) hunks.set(line.change.hunk, true);
      whitespace ||= left.text !== right.text;
      const context = { sign: " ", old: left.old, next: right.next };
      const row = {
        left: { ...context, text: split ? left.text : right.text },
        right: split ? { ...context, text: right.text } : undefined,
      };
      push(row, [left, right]);
    }
  }
  for (const { s1, e1, s2, e2 } of changes) {
    unchanged(s1);
    const whole = s1 === e1 || s2 === e2;
    const shown = (line: Line, removed: boolean): Line => ({
      sign: removed ? "-" : "+",
      text: line.text,
      ...(removed ? { old: line.old } : { next: line.next }),
      ...(line.change && { change: line.change }),
      ...(whole && { whole }),
    });
    const removed = old.slice(s1, e1),
      added = next.slice(s2, e2);
    const git = [...removed, ...added];
    if (git.some((line) => !line.change)) {
      extra = true;
      for (const line of git)
        if (line.change && !hunks.get(line.change.hunk)) hunks.set(line.change.hunk, false);
    }
    if (split)
      for (let i = 0; i < Math.max(removed.length, added.length); i++)
        push(
          { left: removed[i] && shown(removed[i], true), right: added[i] && shown(added[i], false) },
          [removed[i], added[i]],
        );
    else git.forEach((line, i) => push({ left: shown(line, i < removed.length) }, [line]));
    a = e1;
    b = e2;
  }
  unchanged(old.length);
  if (!hunks.size && !extra) return;
  // Without a hidden whitespace edit and with every shown line from Git, only
  // line endings can differ.
  const hidden = whitespace ? "Whitespace" : extra ? undefined : "Line ending";
  return { rows: result, whitespace, plain: !changes.length, hunks, hidden };
}

/**
 * The same for a patch that has only a few lines around each change. A hunk whose changes are all
 * hidden is left out, unless `keep` wants it.
 */
export function hunkPreviews(rows: Row[], split: boolean, keep?: (hunk: Row[]) => boolean) {
  const shown: Row[] = [];
  const hunks = new Map<number, boolean>();
  const work = allWork();
  let found = false,
    whitespace = false,
    plain = true,
    unnamed = false;
  for (let start = 0; start < rows.length;) {
    let end = start + 1;
    while (end < rows.length && rows[end].hunkIndex === undefined) end++;
    const [header, ...lines] = rows.slice(start, end);
    start = end;
    const view = whitespacePreview(lines, split, false, work);
    if (!view) {
      shown.push(header, ...lines);
      plain = false;
      continue;
    }
    found = true;
    whitespace ||= view.whitespace;
    unnamed ||= !view.hidden;
    for (const [hunk, hidden] of view.hunks) hunks.set(hunk, hidden);
    plain &&= view.plain;
    // The header has the control of its hunk.
    const body = view.rows.map(({ left, right }) => ({ left, right }));
    if (!view.plain || keep?.(body)) shown.push(header, ...body);
  }
  if (!found) return;
  const hidden = whitespace ? "Whitespace" : unnamed ? undefined : "Line ending";
  return { rows: shown, whitespace, plain, hunks, hidden };
}

export type Selection = { anchor: ChangePosition; hunks: Map<number, Set<number>>; count: number };

// A selection made in another view can name Git lines that have no row here.
// Leave those out, so neither the bar nor a stage request can include them.
export function shownSelection(selection: Selection | undefined, rows: Row[]) {
  if (!selection) return;
  const hunks = new Map<number, Set<number>>();
  let count = 0;
  for (const { left, right } of rows)
    for (const change of [left?.change, right?.change]) {
      if (!change || !selection.hunks.get(change.hunk)?.has(change.index)) continue;
      const lines = hunks.get(change.hunk) ?? new Set();
      hunks.set(change.hunk, lines.add(change.index));
      count++;
    }
  if (count === selection.count) return selection;
  if (count) return { anchor: selection.anchor, hunks, count };
}
