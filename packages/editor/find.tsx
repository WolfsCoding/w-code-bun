import {
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  ChevronDown,
  ChevronRight,
  Replace,
  ReplaceAll,
  WholeWord,
  X,
} from "lucide-react";
import { useLayoutEffect, useRef } from "react";
import { type Selection } from "./model";

export type Search = {
  mode: "find" | "replace" | "goto";
  query: string;
  replacement: string;
  matchCase: boolean;
  whole: boolean;
};
export const initialSearch: Search = {
  mode: "find",
  query: "",
  replacement: "",
  matchCase: false,
  whole: false,
};

export function findMatches(text: string, search: Search | null) {
  const found: Selection[] = [];
  if (!search?.query || search.mode === "goto") return found;
  const pattern = search.query.replace(/[.*+?^\x24{}()|[\]\\]/g, "\\$&");
  const re = new RegExp(
    search.whole ? "(?<![\\p{L}\\p{N}_])" + pattern + "(?![\\p{L}\\p{N}_])" : pattern,
    search.matchCase ? "gu" : "giu",
  );
  for (const match of text.matchAll(re))
    found.push({ start: match.index, end: match.index + match[0].length });
  return found;
}

export function FindBar({
  search,
  update,
  close,
  move,
  replace,
  index,
  count,
  lineCount,
}: {
  search: Search;
  update: (s: Search) => void;
  close: () => void;
  move: (step: number) => void;
  replace: (all: boolean) => void;
  index: number;
  count: number;
  lineCount: number;
}) {
  const field = useRef<HTMLInputElement>(null);
  const go = search.mode === "goto",
    expanded = search.mode === "replace";
  useLayoutEffect(() => {
    field.current?.select();
  }, [go]);
  const invalid =
    go &&
    !!search.query &&
    (!/^\d+([:,]\d+)?$/.test(search.query) ||
      Number(search.query.split(/[:,]/)[0]) < 1 ||
      Number(search.query.split(/[:,]/)[0]) > lineCount);
  return (
    <div
      role="dialog"
      aria-label={go ? "Line navigation" : "Find in file"}
      className={go ? "we-goto" : "we-find"}
      onKeyDown={(e) => {
        if (e.key === "Escape") {
          e.preventDefault();
          close();
        }
        if (e.key === "Enter") {
          e.preventDefault();
          if (!invalid) {
            if (e.target === field.current) move(e.shiftKey ? -1 : 1);
            else if (e.target instanceof HTMLInputElement) replace(e.ctrlKey || e.metaKey);
            else if (e.target instanceof HTMLButtonElement) e.target.click();
          }
        }
      }}
    >
      {go ? (
        <>
          <input
            ref={field}
            aria-label="Go to line"
            aria-invalid={invalid}
            value={search.query}
            onChange={(e) => update({ ...search, query: e.target.value })}
            placeholder="Go to Line/Column…"
          />
          <div role="status">
            {invalid ? "Invalid location. " : ""}Enter a line number from 1 to {lineCount}, optionally
            followed by :column.
          </div>
        </>
      ) : (
        <>
          <div className="we-strip">
            <button
              aria-label="Toggle replace"
              aria-expanded={expanded}
              onClick={() => update({ ...search, mode: expanded ? "find" : "replace" })}
            >
              {expanded ? <ChevronDown /> : <ChevronRight />}
            </button>
            <div className="we-field">
              <input
                ref={field}
                aria-label="Find"
                placeholder="Find"
                value={search.query}
                onChange={(e) => update({ ...search, query: e.target.value })}
              />
              <button
                title="Match case"
                aria-pressed={search.matchCase}
                onClick={() => update({ ...search, matchCase: !search.matchCase })}
              >
                <CaseSensitive />
              </button>
              <button
                title="Match whole word"
                aria-pressed={search.whole}
                onClick={() => update({ ...search, whole: !search.whole })}
              >
                <WholeWord />
              </button>
            </div>
            <span role="status">
              {count ? (index < 0 ? "?" : index + 1) + " of " + count : search.query ? "No results" : ""}
            </span>
            <button title="Previous match (Shift+Enter)" disabled={!count} onClick={() => move(-1)}>
              <ArrowUp />
            </button>
            <button title="Next match (Enter)" disabled={!count} onClick={() => move(1)}>
              <ArrowDown />
            </button>
            <button title="Close (Escape)" onClick={close}>
              <X />
            </button>
          </div>
          {expanded && (
            <div className="we-strip we-replace">
              <div className="we-field">
                <input
                  aria-label="Replace"
                  placeholder="Replace"
                  value={search.replacement}
                  onChange={(e) => update({ ...search, replacement: e.target.value })}
                />
              </div>
              <button title="Replace (Enter)" disabled={!count} onClick={() => replace(false)}>
                <Replace />
              </button>
              <button title="Replace all (Ctrl+Enter)" disabled={!count} onClick={() => replace(true)}>
                <ReplaceAll />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
