import ignore from "ignore";
import type { Workspace } from "./index";
import type { SearchOptions, SearchResults, SearchLine } from "../protocol/search";
import { ignoredPaths } from "./git";

const excludedFolders = new Set([
  "node_modules",
  ".hutch",
  "build",
  "dist",
  "out",
  ".next",
  "coverage",
  "target",
]);
const word = "[\\p{Letter}\\p{Mark}\\p{Number}_]";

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

// A bare glob applies at any depth. "./" anchors to this checkout. Keep brace lists intact.
function patterns(input = "") {
  const globs = input
    .split(/,(?![^{}]*\})/)
    .map((s) => s.trim().replaceAll("\\", "/").replace(/\/$/, ""))
    .filter(Boolean)
    .map((s) => {
      const pattern = s.startsWith("./") ? s.slice(2) : "**/" + s;
      return new Bun.Glob(process.platform === "win32" ? pattern.toLowerCase() : pattern);
    });
  return (path: string) =>
    globs.some((glob) => glob.match(process.platform === "win32" ? path.toLowerCase() : path));
}

type Rules = { offset: number; matcher: ignore.Ignore }[];
function decision(rules: Rules, path: string) {
  for (const { offset, matcher } of rules) {
    const result = matcher.test(path.slice(offset));
    if (result.ignored || result.unignored) return result.ignored;
  }
}

export async function searchContents(
  ws: Workspace,
  root: string,
  options: SearchOptions,
  signal?: AbortSignal,
  legacy = false,
) {
  const results: SearchResults = { groups: [], truncated: false };
  if (!options.query.trim()) return results;
  const regex = expression(options);
  const include = patterns(options.include);
  const exclude = patterns(options.exclude);
  const scope = options.paths && new Set(options.paths);
  const folders = new Set<string>();
  for (const path of scope ?? []) {
    for (let i = path.indexOf("/"); i >= 0; i = path.indexOf("/", i + 1)) folders.add(path.slice(0, i));
  }
  const useIgnore = options.useIgnore !== false;
  signal?.throwIfAborted();
  const ignored = useIgnore
    ? await ignoredPaths(root).catch(() => new Set<string>())
    : new Set<string>();
  const limit = legacy ? 200 : 500;
  let rows = 0,
    occurrences = 0,
    previewLength = 0;
  async function visit(dir: string, git: Rules, local: Rules, included: boolean): Promise<boolean> {
    signal?.throwIfAborted();
    const entries = await ws.list(dir);
    if (useIgnore) {
      for (const entry of entries) {
        if (entry.name !== ".gitignore" && entry.name !== ".ignore") continue;
        const file = await ws.read(entry.path).catch(() => null);
        if (!file) continue;
        const rule = {
          offset: dir ? dir.length + 1 : 0,
          matcher: ignore({ ignorecase: process.platform === "win32" }).add(file.text),
        };
        if (entry.name === ".ignore") local = [rule, ...local];
        else git = [rule, ...git];
      }
    }
    for (const { path, name, directory } of entries) {
      signal?.throwIfAborted();
      if (scope && !(directory ? folders : scope).has(path)) continue;
      if (exclude(path)) continue;
      const inScope = included || include(path);
      if (!directory && !inScope) continue;
      const key = directory ? path + "/" : path;
      if (
        useIgnore &&
        (decision(local, key) ??
          decision(git, key) ??
          (ignored.has(key) || (directory && excludedFolders.has(name))))
      )
        continue;
      if (directory) {
        if (
          await visit(path, git, local, inScope).catch((error) => {
            if (signal?.aborted || (error.code !== "EACCES" && error.code !== "ENOENT")) throw error;
            return false;
          })
        )
          return true;
        continue;
      }
      const file = await ws.read(path).catch(() => null);
      if (!file) continue;
      const { text, version } = file;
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
        if (previewLength > 4_000_000) throw Error("Replacement preview too large. Narrow the search.");
        row.occurrences.push({
          start,
          end: start + match[0].length,
          column: start - lineStart + 1,
          length: match[0].replace(/\r\n/g, "\n").length,
          replacement: value,
        });
        if (++occurrences >= 10000) return true;
      }
    }
    return false;
  }
  if (await visit("", [], [], !options.include?.trim())) results.truncated = true;
  return results;
}
