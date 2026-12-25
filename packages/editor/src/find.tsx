import {
  ArrowDown,
  ArrowUp,
  CaseSensitive,
  CaseUpper,
  ChevronDown,
  ChevronRight,
  Ellipsis,
  Regex,
  Replace,
  ReplaceAll,
  TextSelect,
  WholeWord,
  X,
} from "@w-code/icons";
import { useId, useLayoutEffect, useRef, useState } from "react";
import type { Command } from "@w-code/preferences/keymap";
import { ariaKey } from "@w-code/preferences/keys";
import type { FindOptions, Search } from "./search";
import type { Destination } from "./goto";

export type FindOption = keyof FindOptions | "scope";
export const findCommands: { [C in Command]?: FindOption } = {
  findCase: "matchCase",
  findWord: "whole",
  findRegex: "regex",
  findSelection: "scope",
  findPreserveCase: "preserveCase",
};

export function FindBar({
  search,
  update,
  close,
  move,
  replace,
  index,
  count,
  error,
  busy,
  destination,
  scoped,
  canScope,
  toggle,
  focusOnOpen,
}: {
  search: Search;
  focusOnOpen: boolean;
  update: (s: Search) => void;
  close: () => void;
  move: (step: number) => void;
  replace: (all: boolean) => void;
  index: number;
  count: number;
  error?: string;
  busy?: boolean;
  destination?: Destination;
  scoped: boolean;
  canScope: boolean;
  toggle: (option: FindOption) => void;
}) {
  const field = useRef<HTMLInputElement>(null);
  const replacement = useRef<HTMLInputElement>(null);
  const optionsButton = useRef<HTMLButtonElement>(null);
  const [optionsOpen, setOptionsOpen] = useState(false);
  useLayoutEffect(() => {
    if (optionsOpen) field.current?.parentElement?.querySelector("button")?.focus();
  }, [optionsOpen]);
  const errorId = useId();
  const go = search.mode === "goto",
    expanded = search.mode === "replace";
  const lastResult = useRef("");
  const status = count ? (index < 0 ? "?" : index + 1) + " of " + count : "";
  useLayoutEffect(() => {
    if (!busy) lastResult.current = status;
  }, [busy, status]);
  useLayoutEffect(() => {
    if (!focusOnOpen) return;
    const target = expanded && search.query ? replacement : field;
    target.current?.select();
  }, [go]);
  const invalid = go && !!search.query && !destination?.target;
  return (
    <div
      role="dialog"
      aria-label={go ? "Line navigation" : "Find in file"}
      className={go ? "we-goto" : "we-find"}
      data-options={optionsOpen}
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing || e.getModifierState("AltGraph")) return;
        if (e.key === "Escape") {
          e.preventDefault();
          if (optionsOpen && optionsButton.current?.offsetWidth) {
            setOptionsOpen(false);
            optionsButton.current.focus();
            return;
          }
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
          <div role="status">{destination?.hint}</div>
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
                aria-invalid={!!error}
                aria-describedby={error ? errorId : undefined}
                placeholder="Find"
                value={search.query}
                onChange={(e) => update({ ...search, query: e.target.value })}
              />
              <button
                data-tip
                aria-label="Match case"
                aria-keyshortcuts={ariaKey("findCase")}
                aria-pressed={search.matchCase}
                onClick={() => toggle("matchCase")}
              >
                <CaseSensitive />
              </button>
              <button
                data-tip
                aria-label="Match whole word"
                aria-keyshortcuts={ariaKey("findWord")}
                aria-pressed={search.whole}
                onClick={() => toggle("whole")}
              >
                <WholeWord />
              </button>
              <button
                data-tip
                aria-label="Use Regular Expression"
                aria-keyshortcuts={ariaKey("findRegex")}
                aria-pressed={search.regex}
                onClick={() => toggle("regex")}
              >
                <Regex />
              </button>
            </div>
            <span role="status" aria-busy={!!busy}>
              {busy ? lastResult.current || "…" : status || (error ? "" : "No results")}
            </span>
            <button
              data-tip
              aria-label="Previous match"
              aria-keyshortcuts="Shift+Enter"
              disabled={!count}
              onClick={() => move(-1)}
            >
              <ArrowUp />
            </button>
            <button
              data-tip
              aria-label="Next match"
              aria-keyshortcuts="Enter"
              disabled={!count}
              onClick={() => move(1)}
            >
              <ArrowDown />
            </button>
            <button
              className="we-scope-toggle"
              data-tip
              aria-label="Find in Selection"
              aria-keyshortcuts={ariaKey("findSelection")}
              aria-pressed={scoped}
              disabled={!scoped && !canScope}
              onClick={() => toggle("scope")}
            >
              <TextSelect />
            </button>
            <button
              className="we-find-options"
              ref={optionsButton}
              data-tip
              aria-label="Find options"
              aria-expanded={optionsOpen}
              data-active={search.matchCase || search.whole || search.regex || scoped}
              onClick={() => setOptionsOpen(!optionsOpen)}
            >
              <Ellipsis />
            </button>
            <button data-tip aria-label="Close" aria-keyshortcuts="Escape" onClick={close}>
              <X />
            </button>
          </div>
          {error && (
            <div className="we-find-error" id={errorId} role="alert">
              {error}
            </div>
          )}
          {expanded && (
            <div className="we-strip we-replace">
              <div className="we-field">
                <input
                  ref={replacement}
                  aria-label="Replace"
                  placeholder="Replace"
                  value={search.replacement}
                  onChange={(e) => update({ ...search, replacement: e.target.value })}
                />
                <button
                  data-tip
                  aria-label="Preserve Case"
                  aria-keyshortcuts={ariaKey("findPreserveCase")}
                  aria-pressed={search.preserveCase}
                  onClick={() => toggle("preserveCase")}
                >
                  <CaseUpper />
                </button>
              </div>
              <button
                data-tip
                aria-label="Replace"
                aria-keyshortcuts="Enter"
                disabled={!count && !busy}
                onClick={() => replace(false)}
              >
                <Replace />
              </button>
              <button
                data-tip
                aria-label="Replace all"
                aria-keyshortcuts="Control+Enter"
                disabled={!count && !busy}
                onClick={() => replace(true)}
              >
                <ReplaceAll />
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
