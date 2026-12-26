import * as Effect from "effect/Effect";
import { scriptWorker, WorkerFailure } from "./language/worker";
import { useEffect, useLayoutEffect, useMemo, useRef, useState } from "react";
import { unchangedEdges, type Selection } from "./model";
import workerSource from "./regex.worker.js" with { type: "text" };

export type FindOptions = {
  matchCase: boolean;
  whole: boolean;
  regex: boolean;
  preserveCase: boolean;
};
export type Search = FindOptions & {
  mode: "find" | "replace" | "goto";
  query: string;
  replacement: string;
};
export const initialSearch: Search = {
  mode: "find",
  query: "",
  replacement: "",
  matchCase: false,
  whole: false,
  regex: false,
  preserveCase: false,
};

// An editor group reuses one Find controller when the active file changes.
// Matches, pending navigation, and selection scope still belong to the file.
export class FindSession {
  opened = false;
  visible = false;
  last = initialSearch;
  // In-memory only. A covered sibling can resume its current file once.
  paused = false;
  path?: string;
  scope?: Selection;

  // Only booleans cross the workspace boundary. Keep this group's query
  // and replacement even if the caller passes a structurally wider object.
  forFile(options: Partial<FindOptions> = this.last): Search {
    return {
      ...this.last,
      matchCase: options.matchCase === true,
      whole: options.whole === true,
      regex: options.regex === true,
      preserveCase: options.preserveCase === true,
    };
  }
}

type Range = [number, number] | undefined;
export type Match = Selection & { captures?: Range[]; groups?: Record<string, Range> };
type Result = { matches: Match[]; error?: string; busy?: boolean; preview?: Selection[] };
const empty: Result = { matches: [] };

function escapePattern(text: string) {
  return text.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
}

export function findSeed(text: string, { start, end }: Selection, useWord: boolean, regex: boolean) {
  if (start !== end) {
    if (end - start > 524288) return "";
    const selected = text.slice(start, end);
    if (selected.includes("\n")) return "";
    return regex ? escapePattern(selected) : selected;
  }
  if (!useWord) return "";
  // Bound the look-around on long generated lines. Don't seed partial words.
  const left = text.slice(Math.max(0, start - 1001), start).match(/[\p{L}\p{M}\p{N}_$]+$/u)?.[0] ?? "";
  const right = text.slice(start, start + 1001).match(/^[\p{L}\p{M}\p{N}_$]+/u)?.[0] ?? "";
  const word = left.length + right.length <= 1000 ? left + right : "";
  return regex ? escapePattern(word) : word;
}

// Only paint the unchanged runs while a new regex result is in flight. Drop
// overlapping ranges and never give these provisional offsets to commands.
function previewRanges(matches: Selection[], before: string, after: string) {
  if (!matches.length || before === after) return matches;
  const { at, suffix } = unchangedEdges(before, after);
  const shift = after.length - before.length;
  const preview: Selection[] = [];
  for (const { start, end } of matches) {
    if (end <= at) preview.push({ start, end });
    else if (start >= before.length - suffix) {
      // Deleting between zero-width boundaries can collapse two markers into one.
      if (start === end && preview.at(-1)?.start === start + shift) continue;
      preview.push({ start: start + shift, end: end + shift });
    }
  }
  return preview;
}

export function useMatches(text: string, search: Search | null, scope?: Selection): Result {
  const start = scope?.start ?? 0;
  const end = scope?.end ?? text.length;
  const { query, regex, whole, matchCase } =
    search?.mode === "goto" ? initialSearch : (search ?? initialSearch);
  const request = useMemo(
    () => (query && regex ? { text, query, whole, matchCase, start, end } : null),
    [text, query, regex, whole, matchCase, start, end],
  );
  const [response, setResponse] = useState<{ request: NonNullable<typeof request>; result: Result }>();
  const literal = useMemo(() => {
    if (!query || regex) return empty;
    const pattern = escapePattern(query);
    const word = "[\\p{L}\\p{M}\\p{N}_]";
    const re = new RegExp(
      whole ? "(?<!" + word + ")" + pattern + "(?!" + word + ")" : pattern,
      matchCase ? "gu" : "giu",
    );
    const matches: Match[] = [];
    for (const match of text.slice(start, end).matchAll(re))
      matches.push({ start: start + match.index, end: start + match.index + match[0].length });
    return { matches };
  }, [text, query, regex, whole, matchCase, start, end]);

  useEffect(() => {
    if (!request) {
      setResponse(undefined);
      return;
    }
    // A user expression can backtrack indefinitely. Cancel on edit, close or timeout.
    const search = Effect.acquireUseRelease(
      scriptWorker(workerSource, "W Code Find"),
      (worker) =>
        Effect.callback<Result, WorkerFailure>((resume) => {
          worker.onmessage = (event) => resume(Effect.succeed(event.data));
          worker.onerror = (error) => resume(Effect.fail(new WorkerFailure(error)));
          try {
            worker.postMessage({ ...request, text: request.text.slice(request.start, request.end) });
          } catch (error) {
            resume(Effect.fail(new WorkerFailure(error)));
          }
        }),
      (worker) => Effect.sync(() => worker.terminate()),
    );
    return Effect.runCallback(
      search.pipe(
        Effect.timeout(1500),
        Effect.catch((error) =>
          Effect.succeed<Result>({
            matches: [],
            error:
              error instanceof WorkerFailure
                ? "Regular expression search unavailable"
                : "Regular expression timed out",
          }),
        ),
        Effect.map((result) => setResponse({ request, result })),
      ),
    );
  }, [request]);
  // Rebase from the last painted edit, even when several edits in different
  // parts of the document land before the next worker can finish.
  const painted = useRef<{ text: string; ranges: Selection[] } | null>(null);
  const result = useMemo<Result>(() => {
    if (!request) return literal;
    if (response?.request === request) return response.result;
    const previous = painted.current;
    const preview = previous ? previewRanges(previous.ranges, previous.text, request.text) : undefined;
    return {
      matches: empty.matches,
      preview: preview?.filter((m) => m.start >= request.start && m.end <= request.end),
      busy: true,
    };
  }, [request, response, literal]);
  useLayoutEffect(() => {
    painted.current = request && { text: request.text, ranges: result.preview ?? result.matches };
  }, [request, result]);
  return result;
}
