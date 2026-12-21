import { caret } from "./model";
import type { Change } from "./commands";
import type { Match, Search } from "./search";

// Preserve each part of a hyphenated or underscored name only when both
// strings have the same structure. Mixed case otherwise affects the initial.
function preserve(original: string, value: string): string {
  if (!original || !value) return value;
  const separators = ["-", "_"].filter(
    (s) =>
      original.includes(s) && value.includes(s) && original.split(s).length === value.split(s).length,
  );
  if (separators.length === 1) {
    const [separator] = separators;
    const parts = original.split(separator);
    return value
      .split(separator)
      .map((part, i) => preserve(parts[i], part))
      .join(separator);
  }
  if (original.toUpperCase() === original) return value.toUpperCase();
  if (original.toLowerCase() === original) return value.toLowerCase();
  const first = original[0];
  if (first.toLowerCase() !== first) return value[0].toUpperCase() + value.slice(1);
  if (first.toUpperCase() !== first) return value[0].toLowerCase() + value.slice(1);
  return value;
}

type Piece = string | { token: string; operations: string };

// Parse once per command. Case directives apply to the next capture, even
// across literal text. Escapes stay literal when regex mode is off.
function parse({ replacement, regex }: Search): string | Piece[] {
  if (!regex) return replacement;
  const pieces: Piece[] = [];
  let at = 0,
    operations = "",
    dynamic = false;
  for (const match of replacement.matchAll(/\\.|[$](?:[1-9]\d?|[0$&]|<[^<>]+>)/g)) {
    const token = match[0];
    if (match.index > at) pieces.push(replacement.slice(at, match.index));
    if (token[0] === "\\") {
      if ("ulUL".includes(token[1])) operations += token[1];
      else if (token === "\\n") pieces.push("\n");
      else if (token === "\\t") pieces.push("\t");
      else pieces.push(token === "\\\\" ? "\\" : token);
    } else if (token === "$$") pieces.push("$");
    else {
      pieces.push({ token, operations });
      operations = "";
      dynamic = true;
    }
    at = match.index + token.length;
  }
  if (at < replacement.length) pieces.push(replacement.slice(at));
  return dynamic ? pieces : pieces.join("");
}

function capture(text: string, match: Match, token: string) {
  const captures = match.captures!;
  const read = (range: [number, number] | undefined) => (range ? text.slice(...range) : "");
  if (token.startsWith("$<")) {
    const name = token.slice(2, -1);
    return match.groups && Object.hasOwn(match.groups, name) ? read(match.groups[name]) : "";
  }
  const index = token === "$&" ? 0 : Number(token.slice(1));
  if (index < captures.length) return read(captures[index]);
  // $12 falls back to $1 followed by "2" when there is no twelfth capture.
  if (token.length === 3 && Number(token[1]) < captures.length)
    return read(captures[Number(token[1])]) + token[2];
  return token;
}

function changeCase(value: string, operations: string) {
  let prefix = "";
  for (let i = 0; i < operations.length && i < value.length; i++) {
    switch (operations[i]) {
      case "U":
        return prefix + value.slice(i).toUpperCase();
      case "L":
        return prefix + value.slice(i).toLowerCase();
      case "u":
        prefix += value[i].toUpperCase();
        break;
      case "l":
        prefix += value[i].toLowerCase();
        break;
    }
  }
  return prefix + value.slice(operations.length);
}

// All offsets refer to the unchanged document. Bound the total expansion
// before joining, since lookahead captures can overlap quadratically.
export function replaceMatches(text: string, matches: Match[], search: Search): Change | undefined {
  const pattern = parse(search);
  // Empty optional captures still cost work even though they add no text.
  if (Array.isArray(pattern) && pattern.length * matches.length > 2_000_000) return;
  const parts: string[] = [];
  // Store offsets and lengths only. Captures and replacement strings need
  // not survive the command for a sibling to follow its selection on undo.
  const replacements = new Uint32Array(matches.length * 3);
  let slot = 0;
  const maxInserted = 16_000_000;
  let end = 0,
    added = 0,
    first = 0;
  for (const match of matches) {
    const previous = added;
    parts.push(text.slice(end, match.start));
    if (typeof pattern === "string") {
      const insert = search.preserveCase
        ? preserve(text.slice(match.start, match.end), pattern)
        : pattern;
      added += insert.length;
      if (added > maxInserted) return;
      parts.push(insert);
    } else {
      for (const piece of pattern) {
        const value =
          typeof piece === "string"
            ? piece
            : changeCase(capture(text, match, piece.token), piece.operations);
        added += value.length;
        if (added > maxInserted) return;
        if (value) parts.push(value);
      }
    }
    if (match === matches[0]) first = match.start + added;
    replacements[slot++] = match.start;
    replacements[slot++] = match.end - match.start;
    replacements[slot++] = added - previous;
    end = match.end;
  }
  parts.push(text.slice(end));
  return { text: parts.join(""), selection: caret(first), replacements };
}
