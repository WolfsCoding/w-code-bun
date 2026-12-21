import type { Selection } from "./model";

export type Mark = { start: number; end: number; kind: string };

// W Code's default editor.wordSeparators. TypeScript's word pattern keeps $ and # in words.
const separators = "`~!@#$%^&*()-=+[{]}\\|;:'\",.<>/?";
const boundary = (c: string | undefined, script: boolean) =>
  c === undefined || /\s/.test(c) || (separators.includes(c) && !(script && (c === "$" || c === "#")));

export function wordAt(text: string, position: number, script: boolean) {
  let start = position,
    end = position;
  while (start > 0 && !boundary(text[start - 1], script)) start--;
  while (end < text.length && !boundary(text[end], script)) end++;
  return start < end ? { start, end } : undefined;
}

function find(text: string, needle: string, matchCase: boolean, whole: boolean) {
  const hay = matchCase ? text : text.toLowerCase();
  const want = matchCase ? needle : needle.toLowerCase();
  const found: { start: number; end: number }[] = [];
  for (let at = hay.indexOf(want); at >= 0; at = hay.indexOf(want, at + want.length)) {
    const end = at + want.length;
    if (!whole || (boundary(text[at - 1], false) && boundary(text[end], false)))
      found.push({ start: at, end });
  }
  return found;
}

// Files without a language service highlight whole-word, case-sensitive text matches.
export function textOccurrences(text: string, word: { start: number; end: number }): Mark[] {
  return find(text, text.slice(word.start, word.end), true, true).map((m) => ({
    ...m,
    kind: "we-word",
  }));
}

// Like W Code's selection highlighter: other matches of a non-empty single-line selection,
// with the find options, unless the find widget already shows the same matches.
export function selectionOccurrences(
  text: string,
  selection: Selection,
  options: { query: string; regex: boolean; matchCase: boolean; whole: boolean; visible: boolean },
): Mark[] {
  const selected = text.slice(selection.start, selection.end);
  if (!selected || selected.includes("\n") || /^[ \t]+$/.test(selected) || selected.length > 200)
    return [];
  const same = options.matchCase
    ? options.query === selected
    : options.query.toLowerCase() === selected.toLowerCase();
  if (options.visible && !options.regex && same) return [];
  return find(text, selected, options.matchCase, options.whole)
    .filter((m) => m.end <= selection.start || m.start >= selection.end)
    .map((m) => ({ ...m, kind: "we-occurrence" }));
}
