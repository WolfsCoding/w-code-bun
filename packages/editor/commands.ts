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
  if (["Tab", "indent", "outdent", "comment"].includes(key)) {
    const lines = block.split("\n");
    const marker = /\.(py|rb|sh|ya?ml|toml|ps1)$/i.test(path) ? "#" : /\.sql$/i.test(path) ? "--" : "//";
    const uncomment = lines.every((line) => !line.trim() || line.trimStart().startsWith(marker));
    let offset = a;
    const replacements: number[] = [];
    let from = start,
      to = end;
    const result = lines.map((line, i) => {
      const spaces = line.match(/^[\t ]*/)![0];
      let at = 0,
        added = "",
        removed = 0;
      if (key === "comment") {
        at = spaces.length;
        if (uncomment && line.trim()) removed = marker.length + Number(line[at + marker.length] === " ");
        else if (line.trim() || lines.length === 1) added = marker + " ";
      } else if (key === "outdent")
        removed = spaces.startsWith("\t") ? 1 : Math.min(unit === "\t" ? 2 : unit.length, spaces.length);
      else if (line || lines.length === 1) added = unit;
      function map(position: number) {
        if (position < offset + at) return 0;
        return added.length - Math.min(removed, position - offset - at);
      }
      if (i || start !== a || empty) from += map(start);
      to += map(end);
      if (added || removed) {
        // Indentation replaces the whitespace prefix on each affected line.
        // Keep the text between prefixes outside the edit ranges.
        if (key === "comment") replacements.push(offset + at, removed, added.length);
        else replacements.push(offset, spaces.length, spaces.length + added.length - removed);
      }
      offset += line.length + 1;
      return line.slice(0, at) + added + line.slice(at + removed);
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
