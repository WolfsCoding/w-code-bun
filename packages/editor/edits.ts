import type { Change } from "./commands";
import type { FileEdits, TextEdit } from "./language/protocol";
import { caret, detectEol, modelText, normalize, type Selection } from "./model";

/**
 * Applies edits that were all computed against `text`, as one undoable change. A selection
 * end inside a replaced range moves to the end of its replacement, and so does one where
 * text is inserted. Returns undefined when the edits overlap or reach past the text, which
 * means they were made for another text.
 */
export function applyEdits(text: string, edits: TextEdit[], selection: Selection): Change | undefined {
  const sorted = edits.toSorted((a, b) => a.start - b.start || a.end - b.end);
  const spans: number[] = [];
  let result = "";
  let at = 0;
  for (const edit of sorted) {
    if (edit.start < at || edit.end < edit.start || edit.end > text.length) return;
    result += text.slice(at, edit.start) + edit.text;
    spans.push(edit.start, edit.end - edit.start, edit.text.length);
    at = edit.end;
  }
  const move = (offset: number) => {
    let delta = 0;
    for (const edit of sorted) {
      if (offset < edit.start) break;
      if (offset < edit.end) return edit.start + delta + edit.text.length;
      delta += edit.text.length - (edit.end - edit.start);
    }
    return offset + delta;
  };
  return {
    text: result + text.slice(at),
    selection: { ...selection, start: move(selection.start), end: move(selection.end) },
    replacements: new Uint32Array(spans),
  };
}

/**
 * Applies the edits of a file to its text. Their offsets may count a line break as one
 * character, as the editor does, or as the file writes it. Returns undefined when the text
 * is not the one the edits were made for.
 */
export function editFile(text: string, edits: FileEdits["edits"]) {
  const fits = (candidate: string) =>
    edits.every((edit) => candidate.slice(edit.start, edit.end) === edit.expect);
  if (fits(text)) return applyEdits(text, edits, caret(0))?.text;
  const plain = normalize(text);
  if (plain === text || !fits(plain)) return;
  const after = applyEdits(plain, edits, caret(0))?.text;
  return after === undefined ? undefined : modelText(after, detectEol(text, true));
}
