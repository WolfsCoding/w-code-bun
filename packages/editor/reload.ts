import type { Selection } from "./model";

// W Code reloads the differing block of complete lines as one replacement.
// Round the prefix down before scanning the suffix so repeated line prefixes
// (e.g. "export const ...") don't consume part of an unchanged line.
function reloadSpan(old: string, next: string) {
  const common = Math.min(old.length, next.length);
  let start = 0;
  for (let i = 0; i < common && old[i] === next[i]; i++) {
    if (old[i] === "\n") start = i + 1;
  }
  let suffix = 0;
  while (suffix < common - start && old[old.length - suffix - 1] === next[next.length - suffix - 1])
    suffix++;
  const boundary = (s: string) => suffix === s.length || s[s.length - suffix - 1] === "\n";
  if (!boundary(old) || !boundary(next)) {
    const newline = old.indexOf("\n", old.length - suffix);
    suffix = newline < 0 ? 0 : old.length - newline - 1;
  }
  return { start, oldEnd: old.length - suffix, newEnd: next.length - suffix };
}

// A hidden editor restores the saved line and column when it becomes visible.
// Both positions use LF-normalized UTF-16 offsets, as in the textarea.
function restoreOffset(old: string, next: string, offset: number) {
  let from = 0,
    to = 0;
  while (from < offset) {
    const line = old.indexOf("\n", from);
    if (line < 0 || line >= offset) break;
    const target = next.indexOf("\n", to);
    if (target < 0) return next.length;
    from = line + 1;
    to = target + 1;
  }
  const end = next.indexOf("\n", to);
  return Math.min(end < 0 ? next.length : end, to + offset - from);
}

function mapRange(range: Selection, start: number, end: number): Selection {
  return start === end ? { start, end } : { start, end, backward: range.backward };
}

export function restoreSelection(old: string, next: string, range: Selection) {
  return mapRange(range, restoreOffset(old, next, range.start), restoreOffset(old, next, range.end));
}

export function moveSelection(range: Selection, start: number, oldEnd: number, newEnd: number) {
  const move = (offset: number) => {
    if (offset < start) return offset;
    return newEnd + Math.max(0, offset - oldEnd);
  };
  return mapRange(range, move(range.start), move(range.end));
}

export function reloadSelection(old: string, next: string, range: Selection, dormant: boolean) {
  if (old === next) return { before: range, after: range };
  const { start, oldEnd, newEnd } = reloadSpan(old, next);
  const delta = newEnd - oldEnd;
  const after = dormant
    ? restoreSelection(old, next, range)
    : moveSelection(range, start, oldEnd, newEnd);
  // Undo operates on the selection after restoration. A live selection
  // swallowed by a changed line stays collapsed at the next line. Keep the
  // pre-truncation range recoverable when an update removed the end of file.
  const undo = (offset: number, original: number) =>
    offset >= newEnd && newEnd < next.length ? offset - delta : original;
  const x = undo(after.start, range.start);
  const y = undo(after.end, range.end);
  const before = mapRange(range, Math.min(x, y), y);
  return { before, after };
}
