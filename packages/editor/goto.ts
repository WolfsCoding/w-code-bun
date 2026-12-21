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
// Match the editor's approximate emoji and full-width character ranges.
const doubleWidth =
  /^[\u2e80-\ud7af\uf900-\ufaff\uff01-\uff5e\uffe0-\uffe6\u231a\u231b\u23f0\u23f3\u2600-\u27bf\u2b50\u2b55\u{1f1e6}-\u{1f1ff}\u{1f300}-\u{1f64f}\u{1f680}-\u{1f6fc}\u{1f7e0}-\u{1f7f0}\u{1f900}-\u{1f9ff}\u{1fa70}-\u{1faf6}]/u;

export function width(s: string, x: number, tabSize: number) {
  return s === "\t" ? tabSize - (x % tabSize) : doubleWidth.test(s) ? 2 : 1;
}

// Quick access uses rendered columns, even for an offset into the document.
function displayColumn(prefix: string, tabSize: number) {
  if (/^[\x20-\x7e]*$/.test(prefix)) return prefix.length + 1;
  let x = 0;
  for (const { segment } of graphemes.segment(prefix)) x += width(segment, x, tabSize);
  return x + 1;
}

// Pick the nearer edge of a tab or wide grapheme, preferring the left edge
// on a tie. The result is a one-based UTF-16 column in the editor model.
function resolveColumn(text: string, requested: number, tabSize: number) {
  if (/^[\x20-\x7e]*$/.test(text)) {
    const end = text.length + 1;
    const column = Math.max(1, Math.min(end, requested < 0 ? end + requested : requested));
    return { column, visible: column };
  }
  if (requested < 0) requested += displayColumn(text, tabSize);
  const x = Math.max(0, requested - 1);
  let left = 0;
  for (const { segment, index } of graphemes.segment(text)) {
    const right = left + width(segment, left, tabSize);
    if (right >= x) {
      const column = index + 1 + (right - x < x - left ? segment.length : 0);
      return { column, visible: x + 1 };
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
    ? `Type a line number to go to (from 1 to ${source.starts.length}).`
    : "Enter a modified line shown in this preview, optionally followed by :column.";
  const offset = /^::?\s*([+-]?\d+)/.exec(value);
  if (full && value.startsWith(":")) {
    const { text, starts } = source;
    if (!offset) return { hint: `Type a character position to go to (from 1 to ${text.length}).` };
    const n = Number(offset[1]);
    const index = Math.max(0, Math.min(text.length, n < 0 ? text.length + n + 1 : n - 1));
    const row = lineAt(starts, index);
    const stop =
      row + 1 === starts.length
        ? text.length
        : starts[row + 1] - (text[starts[row + 1] - 2] === "\r" ? 2 : 1);
    const column = Math.min(index, stop) - starts[row] + 1;
    const visible = displayColumn(text.slice(starts[row], starts[row] + column - 1), tabSize);
    return {
      hint: `Press 'Enter' to go to line ${row + 1} at column ${visible}.`,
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
  const prompt = `Press 'Enter' to go to line ${line}`;
  if (Number.isNaN(requested)) {
    const hint =
      columnField === undefined
        ? prompt + " or enter colon : to add a column number."
        : prompt + ` or enter a column number (from 1 to ${displayColumn(text, tabSize)}).`;
    return { hint, target: { line, column: 1 } };
  }
  const { column, visible } = resolveColumn(text, requested, tabSize);
  return { hint: `${prompt} at column ${visible}.`, target: { line, column } };
}
