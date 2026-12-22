import type { Change } from "./commands";
import type { TextEdit } from "./language/protocol";
import type { Selection } from "./model";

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
