// The match classes and weights follow T3 Code's packages/shared/src/paletteSearch.ts.
// See licenses/t3code.txt.

export type Span = { start: number; end: number };
/** `words` are in lower case. An exact query was typed in double quotes. */
export type Query = { words: string[]; phrase: string; exact: boolean };
export type Field = {
  text: string;
  /** What a match here is worth next to one in the title, which has 1. */
  weight: number;
  /** Names the field in the row when the title does not show why it matched. */
  label?: string;
  /** Not shown in the row, so only a match at the start of a word counts. */
  hidden?: boolean;
};
export type Match = {
  /** From 0.3 inside a word to 1.5 for the whole title, times the field's weight. */
  quality: number;
  /** In the title. */
  spans: Span[];
  /** The field to show when the title has no match. */
  why?: { field: Field; spans: Span[] };
};

export const WHOLE = 1;
export const START = 0.8;
export const INSIDE = 0.3;
const TOGETHER = 0.25;
const SAME = 0.5;

const alphanumeric = /[\p{L}\p{N}]/u;
// These are written without spaces, so every character can start a word.
const unspaced = /[\p{Script=Han}\p{Script=Hiragana}\p{Script=Katakana}\p{Script=Hangul}]/u;
const quotes = /^["“”\s]+|["“”\s]+$/g;

/** In lower case and without accents, with every character where it was. */
export function lower(text: string) {
  const result = text.toLowerCase();
  const same = result.length === text.length ? result : text.replaceAll("İ", "i").toLowerCase();
  return same.replace(/[\u00e0-\u024f\u1e00-\u1eff]/g, (letter) => letter.normalize("NFD")[0]);
}

export function parseQuery(text: string): Query {
  const trimmed = text.trim().normalize("NFC");
  const words = lower(trimmed.replace(quotes, "")).split(/\s+/).filter(Boolean);
  return { words, phrase: words.join(" "), exact: /^["“”].+["“”]$/s.test(trimmed) };
}
export const isWide = (word: string) => unspaced.test(word);

/** Whether a word can start or end between the characters at `at - 1` and `at`. */
function boundary(text: string, at: number) {
  const before = text[at - 1] ?? "";
  const after = text[at] ?? "";
  return (
    !alphanumeric.test(before) ||
    !alphanumeric.test(after) ||
    unspaced.test(before + after) ||
    (/\p{Ll}/u.test(before) && /\p{Lu}/u.test(after))
  );
}
function qualityAt(text: string, start: number, end: number) {
  if (boundary(text, start)) return boundary(text, end) ? WHOLE : START;
  return end - start > 3 ? INSIDE : 0;
}

/** Where `word` fits best. `folded` is `text` in lower case. */
export function locate(text: string, folded: string, word: string) {
  let best: (Span & { quality: number }) | undefined;
  for (let start = folded.indexOf(word); start >= 0; start = folded.indexOf(word, start + 1)) {
    const end = start + word.length;
    const quality = qualityAt(text, start, end);
    if (quality > (best?.quality ?? 0)) best = { start, end, quality };
    if (quality === WHOLE) break;
  }
  return best;
}

/** Where the words stand side by side as typed. The last one can be unfinished, unless it is exact. */
export function together(text: string, folded: string, { words, exact }: Query): Span | undefined {
  for (let from = folded.indexOf(words[0]); from >= 0; from = folded.indexOf(words[0], from + 1)) {
    let end = from + words[0].length;
    const follows = words.slice(1).every((word) => {
      let next = end;
      while (/\s/.test(folded[next] ?? "")) next++;
      if (next === end || !folded.startsWith(word, next)) return false;
      end = next + word.length;
      return true;
    });
    if (follows && boundary(text, from) && (!exact || boundary(text, end))) return { start: from, end };
  }
}

/** Every place a row shows a word of the query. */
export function spansOf(text: string, query: Query): Span[] {
  const folded = lower(text);
  if (query.exact) return [together(text, folded, query) ?? []].flat();
  const spans: Span[] = [];
  for (const word of query.words)
    for (let start = folded.indexOf(word); start >= 0; start = folded.indexOf(word, start + word.length))
      if (qualityAt(text, start, start + word.length)) spans.push({ start, end: start + word.length });
  const merged: Span[] = [];
  for (const span of spans.sort((a, b) => a.start - b.start)) {
    const last = merged.at(-1);
    if (last && span.start <= last.end) last.end = Math.max(last.end, span.end);
    else merged.push(span);
  }
  return merged;
}

/** Every word has to be in one of the fields. The first one is the title. */
export function matchFields(fields: Field[], query: Query): Match | undefined {
  if (!query.words.length) return;
  const folded = fields.map(({ text }) => lower(text));
  const phrase = fields.map(({ text }, i) => together(text, folded[i], query));
  let sum = 0;
  let inTitle = false;
  let why: { field: Field; quality: number } | undefined;
  for (const word of query.words) {
    let best = 0;
    for (const [i, field] of fields.entries()) {
      const found = query.exact ? phrase[i] && { quality: WHOLE } : locate(field.text, folded[i], word);
      if (!found || (field.hidden && found.quality < START)) continue;
      const quality = found.quality * field.weight;
      if (!i) inTitle = true;
      else if (field.label && quality > (why?.quality ?? 0)) why = { field, quality };
      best = Math.max(best, quality);
    }
    if (!best) return;
    sum += best;
  }
  const [title] = fields;
  const bonus = !phrase[0]
    ? 0
    : folded[0] === query.phrase
      ? SAME
      : query.words.length > 1
        ? TOGETHER
        : 0;
  return {
    quality: sum / query.words.length + bonus,
    spans: spansOf(title.text, query),
    why: inTitle || !why ? undefined : { field: why.field, spans: spansOf(why.field.text, query) },
  };
}

/** Groups with a better class of match come first: the whole name, whole words, starts of words. */
export const classOf = (quality: number) =>
  quality >= WHOLE + SAME ? 3 : quality >= WHOLE ? 2 : quality >= START * 0.8 ? 1 : 0;
