import type { SearchGroup, SearchOptions, SearchResults, SearchLine } from "@w-code/contracts/search";

const word = "[\\p{Letter}\\p{Mark}\\p{Number}_]";
const maxOccurrences = 10_000;
const maxPreviewLength = 4_000_000;

function expression(options: SearchOptions) {
  const { query, useRegex, caseSensitive, wholeWord } = options;
  if (query.length > 256) throw Error("Search is limited to 256 characters.");
  try {
    let source = useRegex ? query : query.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
    source = source.replace(/\r?\n/g, "\\r?\\n");
    if (wholeWord) {
      // The boundary wrapper could accidentally balance an invalid expression.
      if (useRegex) new RegExp(source, "u");
      const boundary = "(?!(?<=" + word + ")(?=" + word + "))";
      source = boundary + "(?:" + source + ")" + boundary;
    }
    return new RegExp(source, caseSensitive ? "gmu" : "gimu");
  } catch {
    throw Error("Invalid regular expression");
  }
}

function replacement(match: RegExpMatchArray, options: SearchOptions, eol: string) {
  let text = options.replace!;
  if (options.useRegex) {
    text = text.replace(/\\[nt\\]|\$(?:\d{1,2}|[$&]|<[^>]+>)/g, (token) => {
      switch (token) {
        case "\\n":
          return "\n";
        case "\\t":
          return "\t";
        case "\\\\":
          return "\\";
        case "$$":
          return "$";
        case "$&":
          return match[0];
      }
      if (token.startsWith("$<")) return match.groups?.[token.slice(2, -1)] ?? "";
      const index = Number(token.slice(1));
      return index < match.length ? (match[index] ?? "") : token;
    });
  }
  text = text.replace(/\r?\n/g, eol);
  const original = match[0];
  if (!options.preserveCase || !original || original.toUpperCase() === original.toLowerCase())
    return text;
  if (original === original.toUpperCase()) return text.toUpperCase();
  if (original === original.toLowerCase()) return text.toLowerCase();
  return (
    (original[0] === original[0].toUpperCase()
      ? text.slice(0, 1).toUpperCase()
      : text.slice(0, 1).toLowerCase()) + text.slice(1)
  );
}

// Shared between the workspace scan and the workbench. No filesystem access here.
export function createTextSearch(options: SearchOptions, results: SearchResults, legacy = false) {
  const regex = expression(options);
  const limit = legacy ? 200 : 500;
  let rows = 0,
    occurrences = 0,
    previewLength = 0;
  function scan(path: string, text: string, version: string | null) {
    const eol = text.includes("\r\n") ? "\r\n" : "\n";
    const lines: SearchLine[] = [];
    let line = 1,
      lineStart = 0,
      next = text.indexOf("\n");
    for (const match of text.matchAll(regex)) {
      const start = match.index!;
      while (next >= 0 && next < start) {
        line++;
        lineStart = next + 1;
        next = text.indexOf("\n", lineStart);
      }
      let row = lines.at(-1);
      if (!row || row.line !== line) {
        if (rows === limit) return true;
        if (!legacy && lines.length === 100) {
          results.truncated = true;
          break;
        }
        const clipped = !legacy && start - lineStart > 36;
        const offset = clipped ? start - 18 : lineStart;
        const end = next < 0 ? text.length : next;
        row = {
          line,
          offset,
          clipped,
          text: text.slice(offset, legacy ? end : Math.min(end, offset + 512)).replace(/\r$/, ""),
          occurrences: [],
        };
        if (!lines.length) results.groups.push({ path, version, lines });
        lines.push(row);
        rows++;
      }
      if (legacy && row.occurrences.length) continue;
      const value = options.replace === undefined ? undefined : replacement(match, options, eol);
      previewLength += value?.length ?? 0;
      if (previewLength > maxPreviewLength)
        throw Error("Replacement preview too large. Narrow the search.");
      row.occurrences.push({
        start,
        end: start + match[0].length,
        column: start - lineStart + 1,
        length: match[0].replace(/\r\n/g, "\n").length,
        replacement: value,
      });
      if (++occurrences >= maxOccurrences) return true;
    }
    return false;
  }

  // Buffer hits take priority. Apply the remaining budget to already-matched disk rows.
  function append(group: SearchGroup) {
    const lines: SearchLine[] = [];
    for (const line of group.lines) {
      if (rows === limit || occurrences >= maxOccurrences) return true;
      const available = maxOccurrences - occurrences;
      const hits =
        line.occurrences.length <= available ? line.occurrences : line.occurrences.slice(0, available);
      for (const hit of hits) previewLength += hit.replacement?.length ?? 0;
      if (previewLength > maxPreviewLength)
        throw Error("Replacement preview too large. Narrow the search.");
      if (!lines.length) results.groups.push({ ...group, lines });
      lines.push(hits.length === line.occurrences.length ? line : { ...line, occurrences: hits });
      occurrences += hits.length;
      rows++;
      if (hits.length !== line.occurrences.length) return true;
    }
    return false;
  }
  return { scan, append };
}

export type SearchBuffers = Readonly<Record<string, Readonly<{ text: string; saved: string }>>>;

export function withBufferMatches(
  disk: SearchResults,
  options: SearchOptions,
  buffers: SearchBuffers,
): SearchResults {
  if (!disk.bufferPaths?.length) return disk;
  const results: SearchResults = { groups: [], truncated: disk.truncated };
  const { scan, append } = createTextSearch(options, results);
  for (const path of disk.bufferPaths) {
    if (!Object.hasOwn(buffers, path)) continue;
    const { text, saved } = buffers[path];
    if (
      text === saved ||
      text.length > 1024 * 1024 ||
      text.includes("\0") ||
      new TextEncoder().encode(text).length > 1024 * 1024
    )
      continue;
    if (scan(path, text, null)) return { ...results, truncated: true };
  }
  if (disk.groups.some(append)) results.truncated = true;
  return results;
}
