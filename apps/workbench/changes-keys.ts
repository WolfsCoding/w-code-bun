import type { DiffPosition } from "./changes-layout";
import { resolveGoTo, statusColumn, type Destination } from "../../packages/editor/goto";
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
// UTF-16 offsets.
export function footerColumn(text: string, column: number, tabSize = 4) {
  return statusColumn(text.slice(0, column - 1), tabSize);
}

export function diffDestination(
  value: string,
  source: Parameters<typeof resolveGoTo>[1],
  lines: ModifiedLine[],
  tabSize: number,
) {
  const result = resolveGoTo(value, source, tabSize);
  // A short modified model can still have thousands of original deletions
  // before the destination. Do not promise rows beyond Show more lines.
  const { target } = result;
  if (target && !lines.some((row) => row.line === target.line))
    return { hint: "Line unavailable in this preview" };
  return result;
}

function segments(text: string, columns: number, tabSize: number) {
  if (!columns || text.length > 8000) return { starts: [0], indent: 0 };
  const { breaks, indent } = wrapLine(text, columns, tabSize);
  return { starts: [0, ...breaks], indent };
}

function width(char: string, x: number, tabSize: number) {
  if (char === "\t") return tabSize - (x % tabSize);
  return /[\u2e80-\ud7af\uf900-\ufaff\uff01-\uff5e]|\p{Extended_Pictographic}/u.test(char) ? 2 : 1;
}

// At a soft break the end of one visual row and start of the next share
// a model column. Preserve which one the previous movement landed on.
export type Target = DiffPosition & { preferred?: number; wrapEnd?: boolean; anchor?: DiffPosition };

// Ctrl+Left stops at a word start, Ctrl+Right at a word end. In either
// direction a single separator immediately before a word travels with it.
const separators = new Set("`~!@#$%^&*()-=+[{]}\\|;:'\",.<>/?");
function wordBoundary(text: string, offset: number, left: boolean) {
  const step = left ? -1 : 1;
  const kind = () => {
    const ch = text[left ? offset - 1 : offset];
    if (!ch) return "end";
    if (ch === " " || ch === "\t") return "space";
    return separators.has(ch) ? "separator" : "word";
  };
  while (kind() === "space") offset += step;
  const first = kind();
  if (first === "end") return offset;
  const start = offset;
  while (kind() === first) offset += step;
  if (first === "separator" && offset === start + step) while (kind() === "word") offset += step;
  return offset;
}

export function selectionRange(caret: Target) {
  const a = caret.anchor;
  if (!a || (a.line === caret.line && a.column === caret.column)) return;
  return a.line < caret.line || (a.line === caret.line && a.column < caret.column)
    ? { start: a, end: caret }
    : { start: caret, end: a };
}

export function selectedText(lines: ModifiedLine[], caret: Target) {
  const range = selectionRange(caret);
  if (!range) return "";
  const { start, end } = range;
  return lines
    .filter((row) => row.line >= start.line && row.line <= end.line)
    .map((row) =>
      row.text.slice(
        row.line === start.line ? start.column - 1 : 0,
        row.line === end.line ? end.column - 1 : undefined,
      ),
    )
    .join("\n");
}
export function movePosition(
  lines: ModifiedLine[],
  caret: Target,
  key: string,
  columns: number,
  control = false,
  tabSize = 4,
  pageSize = 1,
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
    if (key === "ArrowLeft" || key === "ArrowRight") {
      const left = key === "ArrowLeft";
      const row = (left ? !at && previous : at === text.length && next) || lines[index];
      const offset = row === lines[index] ? at : left ? row.text.length : 0;
      return { line: row.line, column: wordBoundary(row.text, offset, left) + 1 };
    }
    return;
  }
  if (key === "PageUp" || key === "PageDown") {
    let dest = caret;
    for (let i = 0; i < pageSize; i++) {
      const point = movePosition(
        lines,
        dest,
        key === "PageUp" ? "ArrowUp" : "ArrowDown",
        columns,
        false,
        tabSize,
      );
      if (
        !point ||
        (point.line === dest.line && point.column === dest.column && point.wrapEnd === dest.wrapEnd)
      )
        break;
      dest = point;
    }
    return { line: dest.line, column: dest.column, preferred: dest.preferred, wrapEnd: dest.wrapEnd };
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
  const { starts, indent } = segments(text, columns, tabSize);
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
      preferred += width(segment, preferred, tabSize);
  }
  const up = key === "ArrowUp";
  const adjacent = part + (up ? -1 : 1);
  const within = adjacent >= 0 && adjacent < starts.length;
  const target = within ? lines[index] : up ? previous : next;
  if (!target) return { line, column: up ? 1 : text.length + 1 };
  const dest = within ? { starts, indent } : segments(target.text, columns, tabSize);
  const row = within ? adjacent : up ? dest.starts.length - 1 : 0;
  let offset = dest.starts[row],
    x = offset ? dest.indent : 0;
  for (const { segment } of graphemes.segment(target.text.slice(offset, dest.starts[row + 1]))) {
    const size = width(segment, x, tabSize);
    if (x + size / 2 >= preferred) break;
    x += size;
    offset += segment.length;
  }
  return { line: target.line, column: offset + 1, preferred, wrapEnd: offset === dest.starts[row + 1] };
}
