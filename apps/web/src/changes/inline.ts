// W Code's diff without Monaco: its line comparison, its character comparison
// and the clean-up passes that follow each.
// `rest` says the change runs on through the line break.
export type Span = { start: number; end: number; rest?: true };
// Zero-based ranges on both sides, ends exclusive.
export type Diff = { s1: number; e1: number; s2: number; e2: number };
// `same` is exact equality where `codes` only compare trimmed lines.
type Sequence = {
  codes: number[];
  length: number;
  boundary(at: number): number;
  same(a: number, b: number): boolean;
};

const diff = (s1: number, e1: number, s2: number, e2: number): Diff => ({ s1, e1, s2, e2 });
const move = (d: Diff, by: number) => diff(d.s1 + by, d.e1 + by, d.s2 + by, d.e2 + by);
const swap = (d: Diff) => diff(d.s2, d.e2, d.s1, d.e1);
const join = (a: Diff, b: Diff) =>
  diff(Math.min(a.s1, b.s1), Math.max(a.e1, b.e1), Math.min(a.s2, b.s2), Math.max(a.e2, b.e2));
const overlap = (a: Diff, b: Diff) =>
  diff(Math.max(a.s1, b.s1), Math.min(a.e1, b.e1), Math.max(a.s2, b.s2), Math.min(a.e2, b.e2));

const lower = 0,
  upper = 1,
  end = 3,
  feed = 8;
const weight = [0, 0, 0, 10, 2, 30, 3, 10, 10];
function category(code?: number) {
  if (code === undefined) return end;
  if (code === 10) return feed;
  if (code === 13) return 7;
  if (code === 32 || code === 9) return 6;
  if (code >= 97 && code <= 122) return lower;
  if (code >= 65 && code <= 90) return upper;
  if (code >= 48 && code <= 57) return 2;
  return code === 44 || code === 59 ? 5 : 4;
}
const wordChar = (code?: number) => category(code) < end;

// `tail` says a line follows on both sides, as W Code then compares the
// closing line break too. `lead` starts at the end of the first line.
class Slice {
  readonly codes: number[] = [];
  readonly first = [0];
  readonly cut: number[] = [];
  readonly skip: number;
  constructor(
    readonly lines: string[],
    trim: boolean,
    tail: boolean,
    lead = false,
  ) {
    this.skip = lead ? lines[0].length : 0;
    lines.forEach((line, i) => {
      const from = lead && !i ? "" : line;
      const text = trim ? from.trim() : from;
      this.cut.push(trim ? from.length - from.trimStart().length : 0);
      for (let j = 0; j < text.length; j++) this.codes.push(text.charCodeAt(j));
      if (tail || i < lines.length - 1) {
        this.codes.push(10);
        this.first.push(this.codes.length);
      }
    });
    if (tail) this.cut.push(0);
  }
  get length() {
    return this.codes.length;
  }
  line(offset: number) {
    let line = this.first.length - 1;
    while (line && this.first[line] > offset) line--;
    return line;
  }
  text(start: number, stop: number) {
    return String.fromCharCode(...this.codes.slice(Math.max(start, 0), stop));
  }
  boundary(at: number) {
    const prev = category(at > 0 ? this.codes[at - 1] : undefined);
    const next = category(this.codes[at]);
    if (prev === 7 && next === feed) return 0;
    if (prev === feed) return 150;
    const edge = prev === next ? 0 : prev === lower && next === upper ? 11 : 10;
    return edge + weight[prev] + weight[next];
  }
  word(at: number) {
    if (!wordChar(this.codes[at])) return;
    let start = at,
      stop = at;
    while (start > 0 && wordChar(this.codes[start - 1])) start--;
    while (wordChar(this.codes[stop])) stop++;
    return [start, stop] as const;
  }
  same(a: number, b: number) {
    return this.codes[a] === this.codes[b];
  }
  position(offset: number, left: boolean) {
    const line = this.line(offset);
    const column = offset - this.first[line];
    return { line, column: (line ? 0 : this.skip) + column + (left && !column ? 0 : this.cut[line]) };
  }
  range(start: number, stop: number) {
    const to = this.position(stop, true);
    const from = this.position(start, false);
    return to.line < from.line || (to.line === from.line && to.column < from.column)
      ? { from: to, to }
      : { from, to };
  }
  spans(start: number, stop: number, result: Span[][]) {
    const { from, to } = this.range(start, stop);
    const empty = from.line === to.line && from.column === to.column;
    for (let line = from.line; line <= to.line && line < this.lines.length; line++) {
      const text = this.lines[line];
      // The comparison counts UTF-16 units. Never cut a character in half.
      const inside = (at: number) => at > 0 && at < text.length && text.codePointAt(at - 1)! > 0xffff;
      const span: Span = {
        start: Math.min(line === from.line ? from.column : 0, text.length),
        end: Math.min(line === to.line ? to.column : text.length, text.length),
        rest: line < to.line || undefined,
      };
      if (inside(span.start)) span.start--;
      if (inside(span.end)) span.end++;
      if (span.start < span.end || empty || span.rest) result[line].push(span);
    }
  }
}

function dynamic(a: number[], b: number[], score = (_i: number, _j: number) => 1) {
  const n = a.length,
    m = b.length;
  const best = new Float64Array(n * m),
    run = new Int32Array(n * m),
    way = new Uint8Array(n * m);
  for (let i = 0; i < n; i++)
    for (let j = 0; j < m; j++) {
      const at = i * m + j;
      const across = i ? best[at - m] : 0,
        down = j ? best[at - 1] : 0;
      let extended = -1;
      if (a[i] === b[j]) {
        extended = score(i, j);
        if (i && j) extended += best[at - m - 1] + (way[at - m - 1] === 3 ? run[at - m - 1] : 0);
      }
      const value = Math.max(across, down, extended);
      if (value === extended) run[at] = (i && j ? run[at - m - 1] : 0) + 1;
      way[at] = value === extended ? 3 : value === across ? 1 : 2;
      best[at] = value;
    }
  const result: Diff[] = [];
  let e1 = n,
    e2 = m;
  function report(i: number, j: number) {
    if (i + 1 !== e1 || j + 1 !== e2) result.push(diff(i + 1, e1, j + 1, e2));
    e1 = i;
    e2 = j;
  }
  for (let i = n - 1, j = m - 1; i >= 0 && j >= 0;) {
    const step = way[i * m + j];
    if (step === 3) report(i--, j--);
    else if (step === 1) i--;
    else j--;
  }
  report(-1, -1);
  return result.reverse();
}

/** What the character comparisons of one patch may still cost together. */
export type Work = { steps: number };
export const allWork = (): Work => ({ steps: 20_000_000 });
/** Enough for a run of lines with a few hundred edited characters. */
const always = 200_000;

type Path = { prev?: Path; x: number; y: number; length: number };
function myers(a: number[], b: number[], work = allWork()) {
  const n = a.length,
    m = b.length,
    zero = n + m + 2;
  const reach = new Int32Array(2 * zero + 1);
  const paths: (Path | undefined)[] = [];
  const snake = (x: number, y: number) => {
    while (x < n && y < m && a[x] === b[y]) (x++, y++);
    return x;
  };
  reach[zero] = snake(0, 0);
  paths[zero] = reach[zero] ? { x: 0, y: 0, length: reach[zero] } : undefined;
  const most = Math.max(work.steps, always);
  let k = 0,
    steps = 0;
  search: for (let d = 1; ; d++) {
    const low = -Math.min(d, m + (d % 2)),
      high = Math.min(d, n + (d % 2));
    // W Code gives up after five seconds and marks everything. Bound the work instead.
    if ((steps += high - low) > most) {
      work.steps = 0;
      return [diff(0, n, 0, m)];
    }
    for (k = low; k <= high; k += 2) {
      const top = k === high ? -1 : reach[zero + k + 1];
      const left = k === low ? -1 : reach[zero + k - 1] + 1;
      const x = Math.min(Math.max(top, left), n),
        y = x - k;
      if (y > m) continue;
      const stop = snake(x, y);
      reach[zero + k] = stop;
      const last = paths[zero + k + (x === top ? 1 : -1)];
      paths[zero + k] = stop === x ? last : { prev: last, x, y, length: stop - x };
      if (stop === n && stop - k === m) break search;
    }
  }
  work.steps -= steps;
  const result: Diff[] = [];
  let e1 = n,
    e2 = m;
  for (let path = paths[zero + k]; path; path = path.prev) {
    const x = path.x + path.length,
      y = path.y + path.length;
    if (x !== e1 || y !== e2) result.push(diff(x, e1, y, e2));
    e1 = path.x;
    e2 = path.y;
  }
  if (e1 || e2) result.push(diff(0, e1, 0, e2));
  return result.reverse();
}

function joinByShifting(one: Sequence, two: Sequence, diffs: Diff[]) {
  const a = one.codes,
    b = two.codes;
  if (!diffs.length) return diffs;
  const empty = (d: Diff) => d.s1 === d.e1 || d.s2 === d.e2;
  const result = [diffs[0]];
  for (let i = 1; i < diffs.length; i++) {
    const prev = result.at(-1)!;
    let cur = diffs[i];
    if (empty(cur)) {
      const length = cur.s1 - prev.e1;
      let d = 1;
      while (d <= length && a[cur.s1 - d] === a[cur.e1 - d] && b[cur.s2 - d] === b[cur.e2 - d]) d++;
      if (--d === length) {
        result[result.length - 1] = diff(prev.s1, cur.e1 - length, prev.s2, cur.e2 - length);
        continue;
      }
      cur = move(cur, -d);
    }
    result.push(cur);
  }
  const shifted: Diff[] = [];
  for (let i = 0; i < result.length - 1; i++) {
    const next = result[i + 1];
    let cur = result[i];
    if (empty(cur)) {
      const length = next.s1 - cur.e1;
      let d = 0;
      while (d < length && one.same(cur.s1 + d, cur.e1 + d) && two.same(cur.s2 + d, cur.e2 + d)) d++;
      if (d === length) {
        result[i + 1] = diff(cur.s1 + length, next.e1, cur.s2 + length, next.e2);
        continue;
      }
      cur = move(cur, d);
    }
    shifted.push(cur);
  }
  shifted.push(result.at(-1)!);
  return shifted;
}

// Slide a pure insertion or deletion to the position with the best boundaries.
function settle(d: Diff, a: Sequence, b: Sequence, valid1: number[], valid2: number[]) {
  const same = (by: number) => b.same(d.s2 + by, d.e2 + by);
  let before = 1;
  while (d.s1 - before >= valid1[0] && d.s2 - before >= valid2[0] && same(-before) && before < 100)
    before++;
  before--;
  let after = 0;
  while (d.s1 + after < valid1[1] && d.e2 + after < valid2[1] && same(after) && after < 100) after++;
  let best = 0,
    score = -1;
  for (let by = -before; by <= after; by++) {
    const value = a.boundary(d.s1 + by) + b.boundary(d.s2 + by) + b.boundary(d.e2 + by);
    if (value > score) [score, best] = [value, by];
  }
  return move(d, best);
}

function shiftAll(a: Sequence, b: Sequence, diffs: Diff[]) {
  for (let i = 0; i < diffs.length; i++) {
    const prev = diffs[i - 1],
      cur = diffs[i],
      next = diffs[i + 1];
    const valid1 = [prev ? prev.e1 + 1 : 0, next ? next.s1 - 1 : a.length];
    const valid2 = [prev ? prev.e2 + 1 : 0, next ? next.s2 - 1 : b.length];
    if (cur.s1 === cur.e1) diffs[i] = settle(cur, a, b, valid1, valid2);
    else if (cur.s2 === cur.e2) diffs[i] = swap(settle(swap(cur), b, a, valid2, valid1));
  }
  return diffs;
}

// A word that is mostly changed is marked as a whole.
function extendWords(a: Slice, b: Slice, diffs: Diff[]) {
  const equal: Diff[] = [];
  for (let i = 0; i <= diffs.length; i++) {
    const prev = diffs[i - 1],
      next = diffs[i];
    const e1 = prev?.e1 ?? 0,
      e2 = prev?.e2 ?? 0;
    equal.push(diff(e1, next ? next.s1 : a.length, e2, next ? next.s2 : e2 - e1 + a.length));
  }
  const words: Diff[] = [];
  let last1 = 0,
    last2 = 0;
  const wordAt = (o1: number, o2: number) => {
    const w1 = a.word(o1),
      w2 = b.word(o2);
    return w1 && w2 && diff(w1[0], w1[1], w2[0], w2[1]);
  };
  function scan(o1: number, o2: number, mapping: Diff) {
    if (o1 < last1 || o2 < last2) return;
    let word = wordAt(o1, o2);
    if (!word) return;
    const part = overlap(word, mapping);
    let same = part.e1 - part.s1 + part.e2 - part.s2;
    while (equal.length) {
      const next = equal[0];
      const hit = overlap(next, word);
      if (hit.s1 >= hit.e1 && hit.s2 >= hit.e2) break;
      const other = wordAt(next.s1, next.s2);
      if (!other) break;
      const shared = overlap(other, next);
      same += shared.e1 - shared.s1 + shared.e2 - shared.s2;
      word = join(word, other);
      if (word.e1 < next.e1) break;
      equal.shift();
    }
    if (same < ((word.e1 - word.s1 + word.e2 - word.s2) * 2) / 3) words.push(word);
    last1 = word.e1;
    last2 = word.e2;
  }
  while (equal.length) {
    const next = equal.shift()!;
    if (next.s1 === next.e1) continue;
    scan(next.s1, next.s2, next);
    scan(next.e1 - 1, next.e2 - 1, next);
  }
  const result: Diff[] = [];
  for (let i = 0, j = 0; i < diffs.length || j < words.length;) {
    const one = diffs[i],
      two = words[j];
    const next = one && (!two || one.s1 < two.s1) ? diffs[i++] : words[j++];
    const last = result.at(-1);
    if (last && last.e1 >= next.s1) result[result.length - 1] = join(last, next);
    else result.push(next);
  }
  return result;
}

function joinNear(diffs: Diff[]) {
  const result: Diff[] = [];
  for (const d of diffs) {
    const last = result.at(-1);
    if (last && (d.s1 - last.e1 <= 2 || d.s2 - last.e2 <= 2)) result[result.length - 1] = join(last, d);
    else result.push(d);
  }
  return result;
}

// Two long changes swallow a short unchanged stretch between them, and a
// long change swallows the few characters left on its first and last line.
function joinLong(a: Slice, b: Slice, input: Diff[]) {
  let diffs = input;
  if (!diffs.length) return diffs;
  const size = (s: Slice, start: number, stop: number) =>
    Math.min((s.line(stop) - s.line(start)) * 40 + stop - start, 130) ** 1.5;
  const heavy = (d: Diff) => (size(a, d.s1, d.e1) + size(b, d.s2, d.e2)) ** 1.5;
  for (let round = 0, repeat = true; round <= 10 && repeat; round++) {
    repeat = false;
    const result = [diffs[0]];
    for (const cur of diffs.slice(1)) {
      const last = result.at(-1)!;
      const gap = a.text(last.e1, cur.s1).trim();
      const close =
        a.line(cur.s1) - a.line(last.e1) <= 5 &&
        cur.s1 - last.e1 <= 500 &&
        gap.length <= 20 &&
        !/[\r\n]/.test(gap);
      if (close && heavy(last) + heavy(cur) > (130 ** 1.5) ** 1.5 * 1.3) {
        repeat = true;
        result[result.length - 1] = join(last, cur);
      } else result.push(cur);
    }
    diffs = result;
  }
  const result: Diff[] = [];
  diffs.forEach((cur, i) => {
    const prev = diffs[i - 1],
      next = diffs[i + 1];
    const short = (text: string) =>
      text.length > 0 && text.trim().length <= 3 && cur.e1 - cur.s1 + cur.e2 - cur.s2 > 100;
    const prefix = a.text(a.first.findLast((at) => at <= cur.s1) ?? 0, cur.s1);
    const suffix = a.text(cur.e1, a.first.find((at) => cur.e1 <= at) ?? a.length);
    const grow = short(prefix) ? prefix.length : 0,
      more = short(suffix) ? suffix.length : 0;
    const grown = overlap(
      diff(cur.s1 - grow, cur.e1 + more, cur.s2 - grow, cur.e2 + more),
      diff(prev?.e1 ?? 0, next?.s1 ?? Infinity, prev?.e2 ?? 0, next?.s2 ?? Infinity),
    );
    const last = result.at(-1);
    if (last && grown.s1 === last.e1 && grown.s2 === last.e2)
      result[result.length - 1] = join(last, grown);
    else result.push(grown);
  });
  return result;
}

function refine(a: Slice, b: Slice, work?: Work) {
  let diffs =
    !a.length || !b.length
      ? [diff(0, a.length, 0, b.length)]
      : a.length + b.length < 500
        ? dynamic(a.codes, b.codes)
        : myers(a.codes, b.codes, work);
  diffs = joinByShifting(a, b, joinByShifting(a, b, diffs));
  return joinLong(a, b, joinNear(extendWords(a, b, shiftAll(a, b, diffs))));
}

// The inline change ranges for one replaced run of lines.
export function inlineChanges(
  before: string[],
  after: string[],
  trim: boolean,
  tail: boolean,
  work?: Work,
) {
  const a = new Slice(before, trim, tail),
    b = new Slice(after, trim, tail);
  const result = [before.map((): Span[] => []), after.map((): Span[] => [])];
  for (const d of refine(a, b, work)) {
    a.spans(d.s1, d.e1, result[0]);
    b.spans(d.s2, d.e2, result[1]);
  }
  return result;
}

function lineSequence(lines: string[], codes: number[]): Sequence {
  const indent = (line?: string) => (line === undefined ? 0 : /^[ \t]*/.exec(line)![0].length);
  return {
    codes,
    length: lines.length,
    boundary: (at) => 1000 - indent(lines[at - 1]) - indent(lines[at]),
    same: (a, b) => lines[a] === lines[b],
  };
}

// Two changes with at most four characters of unchanged text between them
// become one when either is larger than five lines.
function joinShort(lines: string[], input: Diff[]) {
  let diffs = input;
  for (let round = 0, repeat = diffs.length > 0; round <= 10 && repeat; round++) {
    repeat = false;
    const result = [diffs[0]];
    for (const cur of diffs.slice(1)) {
      const last = result.at(-1)!;
      const size = (d: Diff) => d.e1 - d.s1 + d.e2 - d.s2;
      const between = lines.slice(last.e1, cur.s1).join("\n").replace(/\s/g, "");
      if (between.length <= 4 && (size(last) > 5 || size(cur) > 5)) {
        repeat = true;
        result[result.length - 1] = join(last, cur);
      } else result.push(cur);
    }
    diffs = result;
  }
  return diffs;
}

// The changed line ranges of a whole file as W Code's diff editor shows them.
// Align by trimmed text when showing whitespace. Otherwise match Git's
// --ignore-all-space, including changes between words on the same line.
export function lineMappings(original: string[], modified: string[], trim: boolean, work = allWork()) {
  if (original.length <= 1 && original.join() === modified.join() && modified.length <= 1) return [];
  if (
    trim &&
    original.length === 1 &&
    modified.length === 1 &&
    !original[0].trim() &&
    !modified[0].trim()
  )
    return [];
  if (original.join("\n") === "" || modified.join("\n") === "")
    return [diff(0, original.length, 0, modified.length)];
  const hashes = new Map<string, number>();
  const hash = (line: string) => {
    const key = trim ? line.replace(/\s+/g, "") : line.trim();
    return hashes.get(key) ?? (hashes.set(key, hashes.size), hashes.size - 1);
  };
  const h1 = original.map(hash),
    h2 = modified.map(hash);
  let diffs =
    h1.length + h2.length < 1700
      ? dynamic(h1, h2, (i, j) =>
          original[i] !== modified[j] ? 0.99 : modified[j] ? 1 + Math.log(1 + modified[j].length) : 0.1,
        )
      : myers(h1, h2);
  const a = lineSequence(original, h1),
    b = lineSequence(modified, h2);
  diffs = joinShort(original, shiftAll(a, b, joinByShifting(a, b, joinByShifting(a, b, diffs))));

  const ranges: Diff[] = [];
  let last: Diff | undefined;
  function compare(d: Diff) {
    const tail = d.e1 < original.length && d.e2 < modified.length;
    // A run that reaches the end of the file and is empty on one side starts
    // at the end of the line before it.
    const lead = !tail && (d.s1 === d.e1 || d.s2 === d.e2) ? 1 : 0;
    const a = new Slice(original.slice(d.s1 - lead, d.e1), trim, tail, !!lead),
      b = new Slice(modified.slice(d.s2 - lead, d.e2), trim, tail, !!lead);
    for (const inner of refine(a, b, work)) {
      const one = a.range(inner.s1, inner.e1),
        two = b.range(inner.s2, inner.e2);
      // A change that ends at the start of a line leaves that line alone, and
      // so does one that starts at the end of a line.
      const end = !one.to.column && !two.to.column ? 0 : 1;
      const start =
        one.from.column >= original[d.s1 - lead + one.from.line].length &&
        two.from.column >= modified[d.s2 - lead + two.from.line].length &&
        one.from.line < one.to.line + end &&
        two.from.line < two.to.line + end
          ? 1
          : 0;
      const range = diff(
        d.s1 - lead + one.from.line + start,
        d.s1 - lead + one.to.line + end,
        d.s2 - lead + two.from.line + start,
        d.s2 - lead + two.to.line + end,
      );
      // Ranges that touch on either side are one change.
      const touch =
        last &&
        ((last.s1 <= range.e1 && range.s1 <= last.e1) || (last.s2 <= range.e2 && range.s2 <= last.e2));
      last = range;
      if (touch) ranges[ranges.length - 1] = join(ranges.at(-1)!, range);
      else ranges.push(range);
    }
  }
  function scan(from: number, to: number, offset: number) {
    if (trim) return;
    for (let i = from; i < to; i++)
      if (original[i] !== modified[i + offset]) compare(diff(i, i + 1, i + offset, i + offset + 1));
  }
  let at = 0,
    offset = 0;
  for (const d of diffs) {
    scan(at, d.s1, offset);
    compare(d);
    at = d.e1;
    offset = d.e2 - d.e1;
  }
  scan(at, original.length, offset);
  return ranges;
}
