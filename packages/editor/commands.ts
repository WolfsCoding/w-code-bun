import { languageOf } from "./languages";
import { caret, head, type Selection } from "./model";

export type Change = { text: string; selection: Selection; replacements?: Uint32Array };
export function replace(
  text: string,
  { start, end }: Selection,
  insert: string,
  selection = caret(start + insert.length),
): Change {
  return {
    text: text.slice(0, start) + insert + text.slice(end),
    selection,
    replacements: new Uint32Array([start, end - start, insert.length]),
  };
}
const pairs: Record<string, string> = {
  "(": ")",
  "[": "]",
  "{": "}",
  '"': '"',
  "'": "'",
  "\x60": "\x60",
};
export function editKey(
  text: string,
  s: Selection,
  key: string,
  path: string,
  unit: string,
  tabSize = 4,
): Change | undefined {
  const { start, end } = s;
  const a = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
  const b = text.indexOf("\n", Math.max(start, end - 1));
  const stop = b < 0 ? text.length : b;
  const prefix = text.slice(a, start);
  const indent = prefix.match(/^[\t ]*/)![0];
  const empty = start === end;
  if (key === "Enter" || key === "below" || key === "above") {
    if (key !== "Enter") {
      const point = key === "above" ? a : stop;
      const spaces = text.slice(a, stop).match(/^[\t ]*/)![0];
      return replace(
        text,
        caret(point),
        key === "above" ? spaces + "\n" : "\n" + spaces,
        caret(point + spaces.length + Number(key === "below")),
      );
    }
    const extra = /[({[]\s*$/.test(prefix) || (/\.py$/i.test(path) && /:\s*$/.test(prefix));
    const insert = "\n" + indent + (extra ? unit : "");
    const closing = extra && pairs[prefix.trimEnd().at(-1)!] === text[end];
    return replace(text, s, insert + (closing ? "\n" + indent : ""), caret(start + insert.length));
  }
  if (key === "Backspace" && empty && start > 0) {
    if (text[start] && pairs[text[start - 1]] === text[start])
      return replace(text, { start: start - 1, end: start + 1 }, "");
    if (unit !== "\t" && /^ +$/.test(prefix))
      return replace(text, { start: start - (prefix.length % unit.length || unit.length), end }, "");
  }
  if (key === "Tab" && !text.slice(start, end).includes("\n")) {
    return replace(text, s, unit === "\t" ? unit : unit.slice(prefix.length % unit.length));
  }
  if (key === "deleteLine") {
    if (stop < text.length) return replace(text, { start: a, end: stop + 1 }, "");
    return replace(text, { start: Math.max(0, a - 1), end: stop }, "");
  }
  const block = text.slice(a, stop);
  if (key === "copyUp") return replace(text, caret(stop), "\n" + block, s);
  if (key === "copyDown") {
    const delta = block.length + 1;
    return replace(text, caret(a), block + "\n", { ...s, start: start + delta, end: end + delta });
  }
  if (key === "up" || key === "down") {
    const up = key === "up";
    if (up ? a === 0 : b < 0) return { text, selection: s };
    const prev = a > 1 ? text.lastIndexOf("\n", a - 2) + 1 : 0;
    const next = text.indexOf("\n", stop + 1);
    const last = next < 0 ? text.length : next;
    // Move the neighbouring line around the block. The contents of the
    // block itself remain selected in other views.
    const from = up ? prev : a;
    const to = up ? stop : last;
    const other = up ? text.slice(prev, a - 1) : text.slice(stop + 1, last);
    const size = other.length + Number(!!block);
    const delta = up ? prev - a : last - stop;
    return {
      text: text.slice(0, from) + (up ? block + "\n" + other : other + "\n" + block) + text.slice(to),
      selection: { ...s, start: start + delta, end: Math.min(text.length, end + delta) },
      replacements: new Uint32Array(
        up ? [prev, size, 0, stop, 0, size] : [a, 0, size, last - size, size, 0],
      ),
    };
  }
  if (key === "comment") return comment(text, s, a, block, path, unit === "\t" ? tabSize : unit.length);
  if (["Tab", "indent", "outdent"].includes(key)) {
    const lines = block.split("\n");
    let offset = a;
    const replacements: number[] = [];
    let from = start,
      to = end;
    const result = lines.map((line, i) => {
      const spaces = line.match(/^[\t ]*/)![0];
      let added = "",
        removed = 0;
      if (key === "outdent")
        removed = spaces.startsWith("\t") ? 1 : Math.min(unit === "\t" ? 2 : unit.length, spaces.length);
      else if (line || lines.length === 1) added = unit;
      function map(position: number) {
        if (position < offset) return 0;
        return added.length - Math.min(removed, position - offset);
      }
      if (i || start !== a || empty) from += map(start);
      to += map(end);
      // Indentation replaces the whitespace prefix on each affected line.
      // Keep the text between prefixes outside the edit ranges.
      if (added || removed)
        replacements.push(offset, spaces.length, spaces.length + added.length - removed);
      offset += line.length + 1;
      return added + line.slice(removed);
    });
    return {
      text: text.slice(0, a) + result.join("\n") + text.slice(stop),
      selection: { ...s, start: from, end: to },
      replacements: new Uint32Array(replacements),
    };
  }
  if (key.length !== 1) return;
  if (empty && text[start] === key && Object.values(pairs).includes(key))
    return { text, selection: caret(start + 1) };
  if (pairs[key] && (!empty || !text[end] || /[\s)\]},;:]/.test(text[end]))) {
    if (empty && /['"]/.test(key) && /[\w\\]$/.test(prefix)) return;
    return replace(text, s, key + text.slice(start, end) + pairs[key], {
      ...s,
      start: start + 1,
      end: end + 1,
    });
  }
}

// W Code's Toggle Line Comment with insertSpace and ignoreEmptyLines. Added markers
// align with the block's smallest indentation, rounded down to the indent size.
function comment(
  text: string,
  s: Selection,
  a: number,
  block: string,
  path: string,
  indentSize: number,
) {
  // A language without a line comment wraps each line in its block comment instead.
  const comments = languageOf(path)?.comments;
  const [marker, closer] =
    comments?.line || !comments?.block ? [comments?.line ?? "//", ""] : comments.block;
  const lines = block.split("\n");
  const first = lines.map((line) => line.search(/[^\t ]/));
  const blank = first.every((i) => i < 0);
  const skip = (i: number) => !blank && first[i] < 0;
  const ends = lines.map((line) => line.trimEnd().length);
  // A line that holds two block comments is not one comment to unwrap.
  const wrapped = (inner: string) =>
    inner.endsWith(closer) && (!closer || inner.indexOf(closer) === inner.length - closer.length);
  const remove =
    !blank &&
    lines.every(
      (line, i) =>
        skip(i) ||
        (line.startsWith(marker, first[i]) && wrapped(line.slice(first[i] + marker.length, ends[i]))),
    );
  const at = lines.map((line, i) => (first[i] < 0 ? line.length : first[i]));
  if (!remove) {
    const column = (line: string, stop: number, limit: number) => {
      let c = 0,
        j = 0;
      for (; c < limit && j < stop; j++) c += line[j] === "\t" ? indentSize - (c % indentSize) : 1;
      return [c, j];
    };
    let min = Infinity;
    lines.forEach((line, i) => skip(i) || (min = Math.min(min, column(line, at[i], min)[0])));
    min = Math.floor(min / indentSize) * indentSize;
    lines.forEach((line, i) => {
      if (skip(i)) return;
      const [c, j] = column(line, at[i], min);
      at[i] = c > min ? j - 1 : j;
    });
  }
  const edits: number[] = [];
  const closes = new Set<number>();
  let offset = a;
  const result = lines.map((line, i) => {
    const start = offset;
    offset += line.length + 1;
    if (skip(i)) return line;
    const end = closer ? Math.max(ends[i], at[i]) : line.length;
    if (!remove) {
      edits.push(start + at[i], 0, marker.length + 1);
      if (closer) closes.add(edits.push(start + end, 0, closer.length + 1) - 3);
      return (
        line.slice(0, at[i]) +
        marker +
        " " +
        line.slice(at[i], end) +
        (closer && " " + closer) +
        line.slice(end)
      );
    }
    const size = marker.length + Number(line[at[i] + marker.length] === " ");
    edits.push(start + at[i], size, 0);
    const space = end - closer.length - 1;
    const tail = closer.length + Number(!!closer && space >= at[i] + size && line[space] === " ");
    if (closer) edits.push(start + end - tail, tail, 0);
    return line.slice(0, at[i]) + line.slice(at[i] + size, end - tail) + line.slice(end);
  });
  // A non-empty selection never grows at its edges. A caret moves past an insertion, but
  // stays inside the comment that closes right after it.
  const map = (p: number, end: boolean) => {
    let delta = 0;
    for (let i = 0; i < edits.length; i += 3) {
      const [at, removed, inserted] = edits.slice(i, i + 3);
      if (p < at || (p === at && (end || closes.has(i)))) break;
      delta += inserted - Math.min(removed, p - at);
    }
    return p + delta;
  };
  const empty = s.start === s.end;
  return {
    text: text.slice(0, a) + result.join("\n") + text.slice(a + block.length),
    selection: { ...s, start: map(s.start, false), end: map(s.end, !empty) },
    replacements: new Uint32Array(edits),
  };
}

export function home(text: string, s: Selection, shift: boolean) {
  const pos = head(s);
  const line = pos ? text.lastIndexOf("\n", pos - 1) + 1 : 0;
  const first = line + text.slice(line).match(/^[\t ]*/)![0].length;
  const point = pos === first ? line : first;
  const anchor = s.backward ? s.end : s.start;
  return shift
    ? { start: Math.min(point, anchor), end: Math.max(point, anchor), backward: point < anchor }
    : caret(point);
}
