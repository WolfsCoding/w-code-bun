import { lineStarts } from "../../packages/editor/model";
import { syntax, type Token } from "../../packages/editor/syntax";
import type { Line, Row } from "./changes-patch";
import { lineChanges } from "./lineChanges";

// Only expand a working-tree preview when the displayed Git postimage matches
// the file. The patch and its change ordinals remain the sole action targets.
export function withContext(rows: Row[], text: string, split = false): Row[] | undefined {
  if (!rows.length || text.length > 80_000) return;
  const lines = text.split(/\r?\n/);
  if (lines.length > 501) return;
  const result: Row[] = [];
  let old = 1,
    next = 1,
    action: number | undefined;
  function fill(end: number) {
    while (next < end) {
      const line = { sign: " ", text: lines[next - 1], old: old++, next: next++ };
      result.push({ left: line, right: split ? { ...line } : undefined });
    }
  }
  for (const row of rows) {
    if (row.hunk) {
      if (row.hunkIndex === undefined) return;
      action = row.hunkIndex;
      const start = Number(/^@@ -\d+(?:,\d+)? \+(\d+)/.exec(row.hunk)?.[1]);
      if (start > lines.length || start < next) return;
      fill(start);
      continue;
    }
    const line = split ? row.right : row.left;
    if (row.left?.old !== undefined && row.left.old !== old++) return;
    if (line?.next !== undefined) {
      if (line.next !== next || line.text !== lines[next - 1]) return;
      next++;
    }
    if ((row.left?.change || line?.change) && action !== undefined) {
      result.push({ ...row, hunkIndex: action });
      action = undefined;
    } else result.push(row);
  }
  fill(lines.length + 1);
  return result;
}

type Range = { start: number; end: number };
export type Run = { text: string; kind?: string; changed?: boolean };

// Feed lexical units to the existing Myers comparison. Trim common edges
// before bounding the cost of a long replacement or minified source line.
export function changedWords(before: string, after: string): Range[][] {
  const words = (s: string) => s.match(/[\p{L}\p{M}\p{N}_$]+|\s+|./gu) ?? [];
  const a = words(before),
    b = words(after);
  let start = 0,
    end = 0,
    offset = 0;
  while (start < a.length && a[start] === b[start]) offset += a[start++].length;
  while (start + end < Math.min(a.length, b.length) && a.at(-1 - end) === b.at(-1 - end)) end++;
  const middle = [a, b].map((side) => side.slice(start, side.length - end));
  const whole = () =>
    middle.map((side) => (side.length ? [{ start: offset, end: offset + side.join("").length }] : []));
  if (middle.some((side) => !side.length || side.length > 96)) return whole();
  const changes = lineChanges(middle[0].join("\n") + "\n", middle[1].join("\n") + "\n");
  if (!changes) return whole();
  return changes.map((spans) => {
    let at = offset;
    const ranges: Range[] = [];
    for (const span of spans) {
      const start = at;
      at += span.text.replaceAll("\n", "").length;
      if (span.changed) ranges.push({ start, end: at });
    }
    return ranges;
  });
}

function runs(text: string, offset: number, tokens: Token[], ranges: Range[]) {
  const result: Run[] = [];
  let t = 0,
    r = 0;
  for (let at = 0; at < text.length;) {
    const token = tokens[t],
      range = ranges[r];
    const end = Math.min(
      text.length,
      token ? (token.start > at + offset ? token.start : token.end) - offset : Infinity,
      range ? (range.start > at ? range.start : range.end) : Infinity,
    );
    result.push({
      text: text.slice(at, end),
      kind: token && token.start <= at + offset ? token.kind : undefined,
      changed: range && range.start <= at,
    });
    if (end + offset === token?.end) t++;
    if (end === range?.end) r++;
    at = end;
  }
  return result;
}

// Lex the old and new sides independently so removed comments and brackets
// cannot change the syntax of the new side. Restart at gaps in Git context.
// W Code leaves leading and trailing whitespace out of inline changes while
// it ignores trim whitespace.
export function patchCode(rows: Row[], path: string, split: boolean, ignoreTrim = false) {
  const code = new Map<Line, Run[]>();
  const edits = new Map<Line, Range[]>();
  const before: Line[] = [],
    after: Line[] = [];
  let removed = 0,
    added = 0;
  function pair(context?: Line) {
    // Stacked deletions are rendered as inline changes in a view zone. Keep
    // the shared prefix of the following line outside the deleted range.
    if (!split && removed && !added) {
      for (let i = 0; i < removed; i++) {
        const line = before[before.length - removed + i];
        if (!line.whole) continue;
        let start = 0;
        if (!i && context) {
          for (const char of line.text) {
            if (!context.text.startsWith(char, start)) break;
            start += char.length;
          }
        }
        if (start < line.text.length) edits.set(line, [{ start, end: line.text.length }]);
      }
    }
    for (let i = 0; i < Math.min(removed, added); i++) {
      const old = before[before.length - removed + i];
      const next = after[after.length - added + i];
      if (old.text.length + next.text.length > 8000) continue;
      const sides = [old, next];
      const texts = sides.map((line) => (ignoreTrim ? line.text.trim() : line.text));
      changedWords(texts[0], texts[1]).forEach((ranges, side) => {
        const line = sides[side];
        const offset = ignoreTrim ? line.text.length - line.text.trimStart().length : 0;
        edits.set(
          line,
          ranges.map(({ start, end }) => ({ start: start + offset, end: end + offset })),
        );
      });
    }
    removed = added = 0;
  }
  function paint(lines: Line[], original: boolean) {
    if (!lines.length) return;
    const text = lines.map((line) => line.text).join("\n");
    const starts = lineStarts(text);
    const tokens = syntax(text, path, starts).rows;
    lines.forEach((line, i) => {
      if ((!split && original && line.sign !== "-") || line.text.length > 8000) return;
      if (tokens[i]?.length || edits.get(line)?.length)
        code.set(line, runs(line.text, starts[i], tokens[i] ?? [], edits.get(line) ?? []));
    });
    lines.length = 0;
  }
  function finish() {
    pair();
    paint(before, true);
    paint(after, false);
  }
  for (const { left, right, hunkIndex } of rows) {
    if (!left && !right) {
      // A missing-final-newline note can sit between the two sides of one edit.
      if (hunkIndex !== undefined) finish();
      continue;
    }
    const next = split ? right : left?.sign === "-" ? undefined : left;
    if (left?.sign === " ") pair(left);
    if (left?.sign === "-") removed++;
    if (next?.sign === "+") added++;
    if (left && left.sign !== "+") before.push(left);
    if (next) after.push(next);
  }
  finish();
  return code;
}
