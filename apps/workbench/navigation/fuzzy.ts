// Ranking ported from VS Code's base/common/fuzzyScorer.ts (MIT, Microsoft), which W Code's
// Go to File uses. Paths use "/" on every platform: VS Code treats "/" and "\" as equal.

export type Match = { start: number; end: number };
export type Item = { label: string; description?: string; path?: string };
export type Score = { score: number; labelMatch?: Match[]; descriptionMatch?: Match[] };
type Piece = { normalized: string; lower: string; contiguous: boolean };
export type Query = Piece & { original: string; values?: Piece[]; containsPathSeparator: boolean };

const IDENTITY = 1 << 18;
const LABEL_PREFIX = 1 << 17;
const LABEL = 1 << 16;
const NONE: Score = { score: 0 };

function piece(text: string): Piece {
  const normalized = text
    .replace(/\\/g, "/")
    .replace(/[*\u2026\s"]/g, "")
    .replace(/(?<=.)#$/, "");
  return {
    normalized,
    lower: normalized.toLowerCase(),
    contiguous: text.startsWith('"') && text.endsWith('"'),
  };
}

export function prepareQuery(original: string): Query {
  const parts = original
    .split(" ")
    .map(piece)
    .filter((p) => p.normalized);
  return {
    ...piece(original),
    original,
    values: original.includes(" ") && parts.length ? parts : undefined,
    containsPathSeparator: /[/\\]/.test(original),
  };
}

const isSeparator = (code: number) => code === 47 || code === 92;

function separatorBonus(code: number) {
  if (isSeparator(code)) return 5;
  return "_-. '\":".includes(String.fromCharCode(code)) ? 4 : 0;
}

function charScore(queryChar: string, target: string, index: number, sequence: number) {
  let score = 1;
  if (sequence > 0) score += Math.min(sequence, 3) * 6 + Math.max(0, sequence - 3) * 3;
  if (queryChar === target[index]) score += 1;
  if (index === 0) return score + 8;
  const bonus = separatorBonus(target.charCodeAt(index - 1));
  if (bonus) return score + bonus;
  const code = target.charCodeAt(index);
  if (code >= 65 && code <= 90 && sequence === 0) score += 2;
  return score;
}

export function scoreFuzzy(
  target: string,
  query: string,
  lower: string,
  fuzzy: boolean,
): [number, number[]] {
  const n = target.length;
  const m = query.length;
  if (!target || !query || n < m) return [0, []];
  const targetLower = target.toLowerCase();
  let found = 0;
  for (let i = 0; i < n && found < m; i++) {
    const a = lower[found];
    const b = targetLower[i];
    if (a === b || (isSeparator(a.charCodeAt(0)) && isSeparator(b.charCodeAt(0)))) found++;
  }
  if (found < m) return [0, []];
  const scores = new Array<number>(m * n).fill(0);
  const matches = new Array<number>(m * n).fill(0);
  for (let q = 0; q < m; q++) {
    const qCode = lower.charCodeAt(q);
    for (let t = 0; t < n; t++) {
      const current = q * n + t;
      const left = t > 0 ? scores[current - 1] : 0;
      scores[current] = left;
      const tCode = targetLower.charCodeAt(t);
      if (qCode !== tCode && !(isSeparator(qCode) && isSeparator(tCode))) continue;
      const diagIndex = (q - 1) * n + t - 1;
      const diag = q > 0 && t > 0 ? scores[diagIndex] : 0;
      if (q > 0 && !diag) continue;
      const sequence = q > 0 && t > 0 ? matches[diagIndex] : 0;
      const score = diag + charScore(query[q], target, t, sequence);
      if (score >= left && (fuzzy || q > 0 || targetLower.startsWith(lower, t))) {
        matches[current] = sequence + 1;
        scores[current] = score;
      }
    }
  }
  const positions: number[] = [];
  for (let q = m - 1, t = n - 1; q >= 0 && t >= 0; t--) {
    if (matches[q * n + t]) {
      positions.push(t);
      q--;
    }
  }
  return [scores[m * n - 1], positions.reverse()];
}

function createMatches(positions: number[]) {
  const result: Match[] = [];
  let last: Match | undefined;
  for (const pos of positions) {
    if (last && last.end === pos) last.end++;
    else result.push((last = { start: pos, end: pos + 1 }));
  }
  return result;
}

function normalizeMatches(matches: Match[]) {
  const result: Match[] = [];
  let current: Match | undefined;
  for (const match of matches.sort((a, b) => a.start - b.start)) {
    if (!current || current.end < match.start || match.end < current.start) {
      current = match;
      result.push(match);
    } else {
      current.start = Math.min(current.start, match.start);
      current.end = Math.max(current.end, match.end);
    }
  }
  return result;
}

function scoreSingle(item: Item, query: Piece, preferLabel: boolean, fuzzy: boolean): Score {
  const { label, description, path } = item;
  if (preferLabel || !description) {
    const [score, positions] = scoreFuzzy(
      label,
      query.normalized,
      query.lower,
      fuzzy && !query.contiguous,
    );
    if (score) {
      const prefix = label.toLowerCase().startsWith(query.lower);
      const base = prefix
        ? LABEL_PREFIX + Math.round((query.normalized.length / label.length) * 100)
        : LABEL;
      return {
        score: base + score,
        labelMatch: prefix ? [{ start: 0, end: query.normalized.length }] : createMatches(positions),
      };
    }
  }
  if (!description) return NONE;
  const prefix = path ? description + "/" : description;
  const [score, positions] = scoreFuzzy(
    prefix + label,
    query.normalized,
    query.lower,
    fuzzy && !query.contiguous,
  );
  if (!score) return NONE;
  const labelMatch: Match[] = [];
  const descriptionMatch: Match[] = [];
  for (const h of createMatches(positions)) {
    if (h.start < prefix.length && h.end > prefix.length) {
      labelMatch.push({ start: 0, end: h.end - prefix.length });
      descriptionMatch.push({ start: h.start, end: prefix.length });
    } else if (h.start >= prefix.length)
      labelMatch.push({ start: h.start - prefix.length, end: h.end - prefix.length });
    else descriptionMatch.push(h);
  }
  return { score, labelMatch, descriptionMatch };
}

export function scoreItem(item: Item, query: Query, fuzzy: boolean): Score {
  if (!query.normalized) return NONE;
  const preferLabel = !item.path || !query.containsPathSeparator;
  if (item.path && query.normalized.toLowerCase() === item.path.toLowerCase())
    return {
      score: IDENTITY,
      labelMatch: [{ start: 0, end: item.label.length }],
      descriptionMatch: item.description ? [{ start: 0, end: item.description.length }] : undefined,
    };
  if (!query.values || query.values.length < 2) return scoreSingle(item, query, preferLabel, fuzzy);
  let score = 0;
  const labelMatch: Match[] = [];
  const descriptionMatch: Match[] = [];
  for (const value of query.values) {
    const result = scoreSingle(item, value, preferLabel, fuzzy);
    if (!result.score) return NONE;
    score += result.score;
    labelMatch.push(...(result.labelMatch ?? []));
    descriptionMatch.push(...(result.descriptionMatch ?? []));
  }
  return {
    score,
    labelMatch: normalizeMatches(labelMatch),
    descriptionMatch: normalizeMatches(descriptionMatch),
  };
}

const span = (matches?: Match[]) => (matches?.length ? matches.at(-1)!.end - matches[0].start : 0);

function distance(item: Item, s: Score) {
  const start = s.descriptionMatch?.length
    ? s.descriptionMatch[0].start
    : s.labelMatch?.length
      ? s.labelMatch[0].start
      : -1;
  let end = -1;
  if (s.labelMatch?.length) {
    end = s.labelMatch.at(-1)!.end;
    if (s.descriptionMatch?.length && item.description) end += item.description.length;
  } else if (s.descriptionMatch?.length) end = s.descriptionMatch.at(-1)!.end;
  return end - start;
}

function compareAnything(a: string, b: string, lookFor: string) {
  const x = a.toLowerCase();
  const y = b.toLowerCase();
  const prefixA = x.startsWith(lookFor);
  const prefixB = y.startsWith(lookFor);
  if (prefixA !== prefixB) return prefixA ? -1 : 1;
  if (prefixA && x.length !== y.length) return x.length - y.length;
  const suffix = Number(y.endsWith(lookFor)) - Number(x.endsWith(lookFor));
  if (suffix) return suffix;
  return x.localeCompare(y, undefined, { numeric: true }) || x.localeCompare(y);
}

function fallback(a: Item, b: Item, query: Query) {
  const lengthA = a.label.length + (a.description?.length ?? 0);
  const lengthB = b.label.length + (b.description?.length ?? 0);
  if (lengthA !== lengthB) return lengthA - lengthB;
  if (a.path && b.path && a.path.length !== b.path.length) return a.path.length - b.path.length;
  if (a.label !== b.label) return compareAnything(a.label, b.label, query.normalized);
  if (a.description && b.description && a.description !== b.description)
    return compareAnything(a.description, b.description, query.normalized);
  if (a.path && b.path && a.path !== b.path) return compareAnything(a.path, b.path, query.normalized);
  return 0;
}

export function compareItems(a: Item, b: Item, sa: Score, sb: Score, query: Query) {
  const x = sa.score;
  const y = sb.score;
  if ((x === IDENTITY || y === IDENTITY) && x !== y) return x === IDENTITY ? -1 : 1;
  if (x > LABEL || y > LABEL) {
    if (x !== y) return x > y ? -1 : 1;
    if (x < LABEL_PREFIX && y < LABEL_PREFIX) {
      const lengthA = span(sa.labelMatch);
      const lengthB = span(sb.labelMatch);
      if (sa.labelMatch?.length && sb.labelMatch?.length && lengthA !== lengthB)
        return lengthA < lengthB ? -1 : 1;
    }
    if (a.label.length !== b.label.length) return a.label.length - b.label.length;
  }
  if (x !== y) return x > y ? -1 : 1;
  const labelA = !!sa.labelMatch?.length;
  const labelB = !!sb.labelMatch?.length;
  if (labelA !== labelB) return labelA ? -1 : 1;
  const da = distance(a, sa);
  const db = distance(b, sb);
  if (da && db && da !== db) return db > da ? -1 : 1;
  return fallback(a, b, query);
}
