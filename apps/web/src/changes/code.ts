import { lineStarts } from "@w-code/editor/model";
import { syntax, type Token } from "@w-code/editor/syntax";
import { allWork, inlineChanges, type Span } from "./inline";
import type { Line, Row } from "./patch";
import { alignChanges, lineChanges } from "./lineChanges";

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

// An empty changed run marks the place where the other side has more text.
// `rest` ends a change that runs on through the line break.
export type Run = { text: string; kind?: string; changed?: boolean; rest?: true };

function runs(text: string, offset: number, tokens: Token[], ranges: Span[]) {
  const result: Run[] = [];
  let t = 0,
    r = 0;
  for (let at = 0; ;) {
    const token = tokens[t],
      range = ranges[r];
    if (range?.start === at && range.end === at) {
      result.push({ text: "", changed: true, rest: range.rest });
      r++;
      continue;
    }
    if (at >= text.length) break;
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
    if (range && range.start < end && end === range.end) {
      result.at(-1)!.rest = range.rest;
      r++;
    }
    at = end;
  }
  return result;
}

// Lex the old and new sides independently so removed comments and brackets
// cannot change the syntax of the new side. Restart at gaps in Git context.
// W Code leaves leading and trailing whitespace out of inline changes while
// it ignores trim whitespace. Otherwise it compares each pair of lines that
// differ only there on its own, and the rest of a replaced run as one text.
export function patchCode(rows: Row[], path: string, split: boolean, ignoreTrim = false) {
  const code = new Map<Line, Run[]>();
  const edits = new Map<Line, Span[]>();
  const work = allWork();
  const before: Line[] = [],
    after: Line[] = [];
  let removed = 0,
    added = 0,
    note = false;
  function mark(old: Line[], next: Line[], trim: boolean, tail: boolean) {
    const texts = [old, next].map((lines) => lines.map((line) => line.text));
    inlineChanges(texts[0], texts[1], trim, tail, work).forEach((lines, side) =>
      lines.forEach((spans, i) =>
        // W Code's stacked view draws no empty marker on a removed line.
        edits.set(
          (side ? next : old)[i],
          side || split ? spans : spans.filter((span) => span.start < span.end),
        ),
      ),
    );
  }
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
    if (removed && added) compare(before.slice(-removed), after.slice(-added), !!context || !note);
    removed = added = 0;
    note = false;
  }
  function compare(old: Line[], next: Line[], tail: boolean) {
    if ([...old, ...next].some((line) => line.text.length > 8000)) return;
    const trimmed = (lines: Line[]) => lines.map((line) => line.text.trim() + "\n").join("");
    const changes = ignoreTrim ? null : lineChanges(trimmed(old), trimmed(next));
    if (!changes) return mark(old, next, ignoreTrim, tail);
    for (const { sides, changed } of alignChanges(changes, "all")) {
      const [a, b] = sides.map(({ start, count }, side) =>
        (side ? next : old).slice(start - 1, start - 1 + count),
      );
      const more =
        tail || sides.every(({ start, count }, side) => start + count <= (side ? next : old).length);
      if (changed) mark(a, b, false, more);
      else
        a.forEach((line, i) => {
          if (line.text !== b[i].text) mark([line], [b[i]], false, more || i < a.length - 1);
        });
    }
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
      else note = true;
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
