import { reloadSelection, restoreSelection } from "./reload";

export type Selection = { start: number; end: number; backward?: boolean };
export type ViewState = Selection & { top: number; left: number };
export const caret = (start: number): Selection => ({ start, end: start });
export const head = (s: Selection) => (s.backward ? s.start : s.end);
export const normalize = (text: string) => text.replace(/\r\n?/g, "\n");

// Count CRLF as one break. W Code uses CRLF only for a strict majority
// of CR-bearing breaks, including isolated CRs. A file without a break gets the platform's.
export function detectEol(raw: string, windows = navigator.platform.startsWith("Win")) {
  if (!raw.includes("\r")) return windows && !raw.includes("\n") ? "\r\n" : "\n";
  let balance = 0;
  for (let i = 0; i < raw.length; i++) {
    if (raw[i] === "\r") {
      balance++;
      if (raw[i + 1] === "\n") i++;
    } else if (raw[i] === "\n") balance--;
  }
  return balance > 0 ? "\r\n" : "\n";
}

export function modelText(text: string, eol: string) {
  return eol === "\n" ? text : text.replaceAll("\n", eol);
}

// W Code's YAML and prompt-basics language defaults override the four-column default.
function defaultTabSize(path: string, text: string) {
  const file = path.replaceAll("\\", "/");
  if (
    /\.(?:e?ya?ml|cff|yaml-tm(?:language|preferences|theme)|winget)$/i.test(file) ||
    text.startsWith("#cloud-config")
  )
    return 2;
  if (
    /\.(?:prompt|instructions|agent|chatmode)\.md$/i.test(file) ||
    /(?:^|\/)(?:SKILL|copilot-instructions)\.md$/i.test(file) ||
    /(?:^|\/)(?:\.(?:github|claude)\/agents\/[^/]+|\.claude\/rules\/.+)\.md$/i.test(file)
  )
    return 2;
  return 4;
}

/** Use the same bounded sample for typing, indentation guides and the status bar. */
export function detectIndentation(text: string, path = "") {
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
  let tabSize = defaultTabSize(path, text);
  if (tabs > spaces) return { unit: "\t", tabSize, label: "Tab Size: " + tabSize };
  let score = 0;
  for (const size of [2, 4, 6, 8, 3, 5, 7]) {
    if (votes[size] > score) {
      score = votes[size];
      tabSize = size;
    }
  }
  if (tabSize === 4 && score && votes[2] * 3 >= score * 2) tabSize = 2;
  return { unit: " ".repeat(tabSize), tabSize, label: tabSize + " spaces" };
}

function baseline(raw: string) {
  return { raw, text: normalize(raw), eol: detectEol(raw) };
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
  replacements?: Uint32Array;
};

/** Unchanged prefix and suffix around a single edit, in UTF-16 offsets. */
export function unchangedEdges(before: string, after: string, limit = before.length) {
  let at = 0,
    suffix = 0;
  const common = Math.min(before.length, after.length);
  while (at < common && at < limit && before[at] === after[at]) at++;
  while (suffix < common - at && before.at(-1 - suffix) === after.at(-1 - suffix)) suffix++;
  return { at, suffix };
}

// Offsets are UTF-16 in the textarea's LF representation, including for CRLF files.
// Keep splices in history so editing a large file does not retain one copy per keystroke.
export class TextBuffer {
  readonly indentation: Readonly<ReturnType<typeof detectIndentation>>;
  private hostValue: string;
  private format: DocumentFormat;
  private undoStack: Edit[] = [];
  private redoStack: Edit[] = [];
  private lastTyping = 0;
  private spans: number[] | Uint32Array = [];
  private inverse = false;
  private readonly observers = new Set<(next: string) => void>();
  private readonly restored = new WeakMap<ViewState, Selection>();
  confirmedReads = 0;
  lastReload = false;
  views = new Map<string, ViewState>();
  text: string;
  constructor(value: string, path = "") {
    this.hostValue = value;
    this.format = baseline(value);
    this.text = this.format.text;
    this.indentation = detectIndentation(value, path);
  }
  get eol() {
    return this.format.eol;
  }
  get value() {
    if (this.text === this.format.text) return this.format.raw;
    return modelText(this.text, this.format.eol);
  }
  boundary() {
    this.lastTyping = 0;
  }
  viewFor(id: string, supplied?: ViewState) {
    const view = supplied ?? this.views.get(id);
    if (!view) return;
    const selection = this.restored.get(view);
    return selection ? { ...view, ...selection } : view;
  }
  private trackViews(next: string) {
    // A second split can receive the new host value while this tab is away.
    // Never mutate the view object shared with the host's saved state.
    for (const view of this.views.values()) {
      this.restored.set(view, restoreSelection(this.text, next, this.restored.get(view) ?? view));
    }
  }
  // Map each mounted view before another edit can overwrite the current
  // spans. The view only needs to hold its latest selection until rendering.
  observeEdits(observer: (next: string) => void) {
    this.observers.add(observer);
    return () => this.observers.delete(observer);
  }
  private commitText(next: string) {
    // Workspace edits can also reload a single mounted view externally.
    if (this.lastReload || this.observers.size > 1) {
      for (const observer of this.observers) observer(next);
    }
    this.text = next;
  }
  // The triples are [original start, removed length, inserted length].
  // Walk left to right. When undoing, earlier edits have already been
  // reversed, so each next span starts at its original offset again.
  siblingSelection(range: Selection): Selection {
    let { start, end } = range;
    let shift = 0;
    for (let i = 0; i < this.spans.length; i += 3) {
      const at = this.spans[i] + shift;
      if (at > end) break;
      const removed = this.spans[i + (this.inverse ? 2 : 1)];
      const added = this.spans[i + (this.inverse ? 1 : 2)];
      const move = (offset: number) =>
        offset < at + removed ? Math.min(offset, at + added) : offset + added - removed;
      // When a prefix grows, keep a selection starting at its old end
      // anchored there. A collapsed caret follows the inserted text.
      if (start !== at + removed || removed > added) start = move(start);
      end = move(end);
      if (!this.inverse) shift += added - removed;
    }
    return start === end || range.start === range.end ? caret(end) : { ...range, start, end };
  }
  change(
    text: string,
    before: Selection,
    after: Selection,
    typing = false,
    replacements?: Uint32Array,
    format = this.format,
  ) {
    if (text === this.text && format === this.format) return;
    this.lastReload = format !== this.format;
    if (this.lastReload) this.trackViews(text);
    // Repeated text makes a native edit ambiguous. Bound the common edges
    // by the selections before and after paste, typing or deletion.
    const native = !this.lastReload && !replacements;
    const { at, suffix: common } = unchangedEdges(
      this.text,
      text,
      native ? Math.min(before.start, after.start) : undefined,
    );
    const suffix = native
      ? Math.max(0, Math.min(common, this.text.length - before.end, text.length - after.end))
      : common;
    const removed = this.text.slice(at, this.text.length - suffix);
    const added = text.slice(at, text.length - suffix);
    this.spans = replacements ?? [at, removed.length, added.length];
    this.inverse = false;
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
        replacements,
      });
      if (this.undoStack.length > 500) this.undoStack.shift();
    }
    this.lastTyping = typing ? now : 0;
    this.redoStack.length = 0;
    this.commitText(text);
    this.format = format;
  }
  // The host may keep passing an unchanged disk snapshot while the user
  // types. Remember it across view unmounts without discarding local edits.
  receive(raw: string, before: Selection, dormant: () => boolean = () => false) {
    if (raw === this.hostValue) return;
    this.hostValue = raw;
    if (raw !== this.value) return this.reload(raw, before, dormant());
  }
  reload(raw: string, selection: Selection, dormant = false) {
    const next = baseline(raw);
    const { before, after } = reloadSelection(this.text, next.text, selection, dormant);
    this.change(next.text, before, after, false, undefined, next);
    return after;
  }
  history(redo = false) {
    this.boundary();
    const step = (redo ? this.redoStack : this.undoStack).pop();
    if (!step) return;
    (redo ? this.undoStack : this.redoStack).push(step);
    const { at, removed, added } = step;
    this.spans = step.replacements ?? [at, removed.length, added.length];
    this.inverse = !redo;
    this.lastReload = step.oldFormat !== step.newFormat;
    const next =
      this.text.slice(0, at) +
      (redo ? added : removed) +
      this.text.slice(at + (redo ? removed : added).length);
    if (this.lastReload) this.trackViews(next);
    this.commitText(next);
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
