import { lineAt } from "./model";

type Document = { text: string; starts: number[] };
type PartialDocument = { lineText: (line: number) => string | undefined };
export type Destination = { hint: string; target?: { line: number; column: number } };

// The status bar counts Unicode code points and tab stops. The editor's
// selection and navigation APIs use UTF-16 offsets.
export function statusColumn(prefix: string, tabSize: number) {
  let x = 0;
  for (const char of prefix) x += char === "\t" ? tabSize - (x % tabSize) : 1;
  return x + 1;
}

export function selectedCharacters(value: string, eol: string) {
  let count = 0;
  for (const char of value) count += char === "\n" ? eol.length : 1;
  return count;
}

const graphemes = new Intl.Segmenter(undefined, { granularity: "grapheme" });
const doubleWidth = /^[\u2e80-\ud7af\uf900-\ufaff\uff01-\uff5e]|^\p{Extended_Pictographic}/u;

// Pick the nearer edge of a tab or wide grapheme, preferring the left edge
// on a tie. The result is a one-based UTF-16 column in the editor model.
function resolveColumn(text: string, requested: number, tabSize: number) {
  if (/^[\x20-\x7e]*$/.test(text)) {
    const end = text.length + 1;
    const column = Math.max(1, Math.min(end, requested < 0 ? end + requested : requested));
    return { column, visible: column };
  }
  const width = (s: string, x: number) =>
    s === "\t" ? tabSize - (x % tabSize) : doubleWidth.test(s) ? 2 : 1;
  const parts = graphemes.segment(text);
  if (requested < 0) {
    let end = 0;
    for (const { segment } of parts) end += width(segment, end);
    requested += end + 1;
  }
  const x = Math.max(0, requested - 1);
  let left = 0;
  for (const { segment, index } of parts) {
    const right = left + width(segment, left);
    if (right >= x) {
      return right - x < x - left
        ? { column: index + segment.length + 1, visible: right + 1 }
        : { column: index + 1, visible: left + 1 };
    }
    left = right;
  }
  return { column: text.length + 1, visible: left + 1 };
}

export function resolveGoTo(
  query: string,
  source: Document | PartialDocument,
  tabSize: number,
): Destination {
  const value = query.trim();
  const full = "starts" in source;
  const range = full
    ? "Enter a line number from 1 to " + source.starts.length + ", optionally followed by :column."
    : "Enter a modified line shown in this preview, optionally followed by :column.";
  const offset = /^::?\s*([+-]?\d+)/.exec(value);
  if (offset && full) {
    const n = Number(offset[1]);
    const { text, starts } = source;
    const index = Math.max(0, Math.min(text.length, n < 0 ? text.length + n + 1 : n - 1));
    const row = lineAt(starts, index);
    const stop =
      row + 1 === starts.length
        ? text.length
        : starts[row + 1] - (text[starts[row + 1] - 2] === "\r" ? 2 : 1);
    const column = Math.min(index, stop) - starts[row] + 1;
    return {
      hint: "Press 'Enter' to go to line " + (row + 1) + " at column " + column + ".",
      target: { line: row + 1, column },
    };
  }
  // Quick access accepts a decimal prefix for each of the first two fields.
  const [lineField, columnField] = value.split(/[:,#]/, 2);
  let line = Number.parseInt(lineField, 10);
  if (Number.isNaN(line)) return { hint: range };
  let text: string | undefined;
  if (full) {
    const count = source.starts.length;
    line = Math.max(1, Math.min(count, line < 0 ? count + line + 1 : line));
    text = source.text.slice(source.starts[line - 1], source.starts[line]).replace(/\r?\n$/, "");
  } else {
    text = source.lineText(line);
    if (text === undefined) return { hint: "Line unavailable in this preview" };
  }
  const requested = Number.parseInt(columnField, 10);
  const { column, visible } = resolveColumn(text, Number.isNaN(requested) ? 1 : requested, tabSize);
  const hint =
    "Press 'Enter' to go to line " +
    line +
    (Number.isNaN(requested) ? " or enter a column number." : " at column " + visible + ".");
  return { hint, target: { line, column } };
}
