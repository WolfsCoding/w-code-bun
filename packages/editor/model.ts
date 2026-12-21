export type Selection = { start: number; end: number; backward?: boolean };
export type ViewState = Selection & { top: number; left: number };
export const caret = (start: number): Selection => ({ start, end: start });
export const head = (s: Selection) => (s.backward ? s.start : s.end);
export const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

/** Use the same bounded sample for typing, indentation guides and the status bar. */
export function detectIndentation(text: string) {
  let tabs = 0,
    spaces = 0,
    previous = 0;
  const votes = Array<number>(9).fill(0);
  for (const [prefix] of text.slice(0, 65536).matchAll(/^[ \t]*(?=\S)/gm)) {
    if (prefix.includes("\t")) {
      tabs++;
      previous = 0;
      continue;
    }
    if (prefix.length > 1) spaces++;
    const delta = Math.abs(prefix.length - previous);
    if (delta <= 8) votes[delta]++;
    previous = prefix.length;
  }
  if (tabs > spaces) return { unit: "\t", tabSize: 2, label: "Tabs" };
  let tabSize = 2;
  for (const size of [4, 6, 8, 3, 5, 7]) if (votes[size] > votes[tabSize]) tabSize = size;
  if (tabSize === 4 && votes[2] * 3 >= votes[4] * 2) tabSize = 2;
  return { unit: " ".repeat(tabSize), tabSize, label: tabSize + " spaces" };
}

function baseline(raw: string) {
  return { raw, text: normalize(raw), eol: raw.match(/\r\n?|\n/)?.[0] ?? "\n" };
}

type DocumentFormat = ReturnType<typeof baseline>;
type Edit = {
  at: number;
  removed: string;
  added: string;
  before: Selection;
  after: Selection;
  oldFormat: DocumentFormat;
  newFormat: DocumentFormat;
};

// Offsets are UTF-16 in the textarea's LF representation, including for CRLF files.
// Keep splices in history so editing a large file does not retain one copy per keystroke.
export class TextBuffer {
  private format: DocumentFormat;
  private undoStack: Edit[] = [];
  private redoStack: Edit[] = [];
  private lastTyping = 0;
  views = new Map<string, ViewState>();
  text: string;
  constructor(value: string) {
    this.format = baseline(value);
    this.text = this.format.text;
  }
  get value() {
    if (this.text === this.format.text) return this.format.raw;
    return this.format.eol === "\n" ? this.text : this.text.replaceAll("\n", this.format.eol);
  }
  boundary() {
    this.lastTyping = 0;
  }
  change(text: string, before: Selection, after: Selection, typing = false, format = this.format) {
    if (text === this.text && format === this.format) return;
    let at = 0,
      suffix = 0;
    const common = Math.min(this.text.length, text.length);
    while (at < common && this.text[at] === text[at]) at++;
    while (suffix < common - at && this.text.at(-1 - suffix) === text.at(-1 - suffix)) suffix++;
    const removed = this.text.slice(at, this.text.length - suffix);
    const added = text.slice(at, text.length - suffix);
    const prev = this.undoStack.at(-1);
    const now = Date.now();
    if (
      typing &&
      prev &&
      now - this.lastTyping < 1000 &&
      !removed &&
      !prev.removed &&
      prev.at + prev.added.length === at &&
      prev.after.end === before.start &&
      before.start === before.end
    ) {
      prev.added += added;
      prev.after = after;
    } else {
      this.undoStack.push({
        at,
        removed,
        added,
        before,
        after,
        oldFormat: this.format,
        newFormat: format,
      });
      if (this.undoStack.length > 500) this.undoStack.shift();
    }
    this.lastTyping = typing ? now : 0;
    this.redoStack.length = 0;
    this.text = text;
    this.format = format;
  }
  reload(raw: string, before: Selection) {
    const next = baseline(raw);
    const after = caret(Math.min(head(before), next.text.length));
    this.change(next.text, before, after, false, next);
    return after;
  }
  history(redo = false) {
    this.boundary();
    const step = (redo ? this.redoStack : this.undoStack).pop();
    if (!step) return;
    (redo ? this.undoStack : this.redoStack).push(step);
    const { at, removed, added } = step;
    this.text =
      this.text.slice(0, at) +
      (redo ? added : removed) +
      this.text.slice(at + (redo ? removed : added).length);
    this.format = redo ? step.newFormat : step.oldFormat;
    return redo ? step.after : step.before;
  }
}

export function lineStarts(text: string) {
  const starts = [0];
  for (let i = text.indexOf("\n"); i >= 0; i = text.indexOf("\n", i + 1)) starts.push(i + 1);
  return starts;
}
export function lineAt(starts: number[], offset: number) {
  let low = 0,
    high = starts.length;
  while (low + 1 < high) {
    const mid = (low + high) >>> 1;
    if (starts[mid] <= offset) low = mid;
    else high = mid;
  }
  return low;
}
export function location(text: string, starts: number[], line: number, column = 1, length = 0) {
  const row = Math.min(starts.length - 1, Math.max(0, Math.trunc(line) - 1));
  const stop = (starts[row + 1] ?? text.length + 1) - 1;
  const start = Math.min(stop, starts[row] + Math.max(0, Math.trunc(column) - 1));
  return { start, end: Math.min(text.length, start + Math.max(0, length)) };
}
