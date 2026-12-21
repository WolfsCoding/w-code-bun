import type { DiffPosition } from "./changes-layout";
import type { Destination } from "../../packages/editor/goto";
import type { Row } from "./changes-patch";
import { wrapLine } from "./changes-wrap";

type ModifiedLine = { line: number; text: string };
export type GoToDiff = {
  (line: number, column?: number): boolean;
  resolve: (value: string) => Destination;
  preview: (value: string) => (() => void) | undefined;
};

// Patch headers, deletion-only rows and gaps between hunks have no target
// on the modified side. Never invent text for a missing line.
export function modifiedLines(rows: Row[], split: boolean) {
  const lines: ModifiedLine[] = [];
  for (const row of rows) {
    const cell = split ? row.right : row.left;
    if (cell?.next) lines.push({ line: cell.next, text: cell.text });
  }
  return lines;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
export function modelOffset(text: string, offset: number) {
  if (offset >= text.length) return text.length;
  return graphemes.segment(text).containing(offset)?.index ?? 0;
}

// W Code's status bar counts code points, while the editor model uses
// UTF-16 offsets. The diff renderer uses a two-cell tab stop.
export function footerColumn(text: string, column: number) {
  let x = 0;
  for (const char of text.slice(0, column - 1)) x += char === "\t" ? 2 - (x % 2) : 1;
  return x + 1;
}

function segments(text: string, columns: number) {
  if (!columns || text.length > 8000) return { starts: [0], indent: 0 };
  const { breaks, indent } = wrapLine(text, columns);
  return { starts: [0, ...breaks], indent };
}

function width(char: string, x: number) {
  if (char === "\t") return 2 - (x % 2);
  return /[\u2e80-\ud7af\uf900-\ufaff\uff01-\uff5e]|\p{Extended_Pictographic}/u.test(char) ? 2 : 1;
}

// At a soft break the end of one visual row and start of the next share
// a model column. Preserve which one the previous movement landed on.
export type Target = DiffPosition & { preferred?: number; wrapEnd?: boolean };
export function movePosition(
  lines: ModifiedLine[],
  caret: Target,
  key: string,
  columns: number,
  control = false,
): Target | undefined {
  const index = lines.findIndex((entry) => entry.line === caret.line);
  if (index < 0) return;
  const { line, text } = lines[index];
  const at = Math.min(caret.column - 1, text.length);
  const previous = lines[index - 1],
    next = lines[index + 1];
  if (control) {
    if (key === "Home") return { line: lines[0].line, column: 1 };
    if (key === "End") return { line: lines.at(-1)!.line, column: lines.at(-1)!.text.length + 1 };
    return;
  }
  if (key === "ArrowLeft") {
    if (!at && previous) return { line: previous.line, column: previous.text.length + 1 };
    return { line, column: modelOffset(text, at - 1) + 1 };
  }
  if (key === "ArrowRight") {
    if (at === text.length && next) return { line: next.line, column: 1 };
    const cluster = graphemes.segment(text).containing(at);
    return { line, column: (cluster ? cluster.index + cluster.segment.length : at) + 1 };
  }
  const { starts, indent } = segments(text, columns);
  const part = starts.findLastIndex((start) => !start || start < at || (start === at && !caret.wrapEnd));
  const start = starts[part];
  if (key === "Home") {
    const nonblank = (from: number) => from + Math.max(0, text.slice(from).search(/\S/));
    const first = start && at !== nonblank(start) ? nonblank(start) : nonblank(0);
    return { line, column: at === first ? 1 : first + 1 };
  }
  if (key === "End") {
    const end = starts[part + 1];
    if (end && end !== at) return { line, column: end + 1, wrapEnd: true };
    return { line, column: text.length + 1 };
  }
  if (key !== "ArrowUp" && key !== "ArrowDown") return;
  let preferred = caret.preferred;
  if (preferred === undefined) {
    preferred = start ? indent : 0;
    for (const { segment } of graphemes.segment(text.slice(start, at)))
      preferred += width(segment, preferred);
  }
  const up = key === "ArrowUp";
  const adjacent = part + (up ? -1 : 1);
  const within = adjacent >= 0 && adjacent < starts.length;
  const target = within ? lines[index] : up ? previous : next;
  if (!target) return { line, column: up ? 1 : text.length + 1 };
  const dest = within ? { starts, indent } : segments(target.text, columns);
  const row = within ? adjacent : up ? dest.starts.length - 1 : 0;
  let offset = dest.starts[row],
    x = offset ? dest.indent : 0;
  for (const { segment } of graphemes.segment(target.text.slice(offset, dest.starts[row + 1]))) {
    const size = width(segment, x);
    if (x + size / 2 >= preferred) break;
    x += size;
    offset += segment.length;
  }
  return { line: target.line, column: offset + 1, preferred, wrapEnd: offset === dest.starts[row + 1] };
}
