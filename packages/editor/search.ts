import { useEffect, useMemo, useState } from "react";
import { caret, type Selection } from "./model";
import type { Change } from "./commands";
import workerSource from "./regex.worker.js" with { type: "text" };

export type Search = {
  mode: "find" | "replace" | "goto";
  query: string;
  replacement: string;
  matchCase: boolean;
  whole: boolean;
  regex: boolean;
};
export const initialSearch: Search = {
  mode: "find",
  query: "",
  replacement: "",
  matchCase: false,
  whole: false,
  regex: false,
};

type Range = [number, number] | undefined;
type Match = Selection & { captures?: Range[]; groups?: Record<string, Range> };
type Result = { matches: Match[]; error?: string; busy?: boolean };
const empty: Result = { matches: [] };
const waiting: Result = { matches: [], busy: true };

export function useMatches(text: string, search: Search | null): Result {
  const { query, regex, whole, matchCase } =
    search?.mode === "goto" ? initialSearch : (search ?? initialSearch);
  const request = useMemo(
    () => (query && regex ? { text, query, whole, matchCase } : null),
    [text, query, regex, whole, matchCase],
  );
  const [response, setResponse] = useState<{ request: typeof request; result: Result }>();
  const literal = useMemo(() => {
    if (!query || regex) return empty;
    const pattern = query.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
    const word = "[\\p{L}\\p{M}\\p{N}_]";
    const re = new RegExp(
      whole ? "(?<!" + word + ")" + pattern + "(?!" + word + ")" : pattern,
      matchCase ? "gu" : "giu",
    );
    const matches: Match[] = [];
    for (const match of text.matchAll(re))
      matches.push({ start: match.index, end: match.index + match[0].length });
    return { matches };
  }, [text, query, regex, whole, matchCase]);

  useEffect(() => {
    if (!request) {
      setResponse(undefined);
      return;
    }
    // A user expression can backtrack indefinitely. Cancel on edit, close or timeout.
    const url = URL.createObjectURL(new Blob([workerSource], { type: "text/javascript" }));
    let worker: Worker | undefined;
    function stop() {
      clearTimeout(timer);
      worker?.terminate();
      URL.revokeObjectURL(url);
    }
    function finish(result: Result) {
      stop();
      setResponse({ request, result });
    }
    const timer = setTimeout(() => finish({ matches: [], error: "Regular expression timed out" }), 1500);
    const failed = () => finish({ matches: [], error: "Regular expression search unavailable" });
    try {
      worker = new Worker(url, { name: "W Code Find" });
      worker.onmessage = (e) => finish(e.data);
      worker.onerror = failed;
      worker.postMessage(request);
    } catch {
      failed();
    }
    return stop;
  }, [request]);
  if (!request) return literal;
  return response?.request === request ? response.result : waiting;
}

function expandToken(text: string, match: Match, token: string) {
  const captures = match.captures!;
  const read = (range: Range) => (range ? text.slice(...range) : "");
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
      return read(captures[0]);
  }
  if (token.startsWith("$<")) {
    const name = token.slice(2, -1);
    return match.groups && Object.hasOwn(match.groups, name) ? read(match.groups[name]) : "";
  }
  const index = Number(token.slice(1));
  if (index < captures.length) return read(captures[index]);
  // $12 falls back to $1 followed by "2" when there is no twelfth capture.
  if (token.length === 3 && Number(token[1]) < captures.length)
    return read(captures[Number(token[1])]) + token[2];
  return token;
}

// Build a single history entry from original offsets. Check the size before
// joining: repeated lookahead captures can expand a short file quadratically.
export function replaceMatches(text: string, matches: Match[], replacement: string): Change | undefined {
  const parts: string[] = [];
  let end = 0,
    remaining = 16_000_000;
  let first = 0;
  for (const match of matches) {
    let insert = replacement;
    if (match.captures) {
      let budget = remaining;
      insert = replacement.replace(/\\[nt\\]|\$(?:\d{1,2}|[$&]|<[^>]+>)/g, (token) => {
        if (budget < 0) return "";
        const value = expandToken(text, match, token);
        budget -= value.length;
        return budget < 0 ? "" : value;
      });
      if (budget < 0) return;
    }
    remaining -= insert.length;
    if (remaining < 0) return;
    if (!parts.length) first = match.start + insert.length;
    parts.push(text.slice(end, match.start), insert);
    end = match.end;
  }
  parts.push(text.slice(end));
  return { text: parts.join(""), selection: caret(first) };
}
