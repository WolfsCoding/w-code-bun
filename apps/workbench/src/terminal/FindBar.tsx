import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "@w-code/icons";
import type { Tab } from "./layout";
import { findMatches, nextMatch, reveal, type Match } from "./find";

/** Finds text in the output of a terminal. It looks like Find in thread. */
export function FindBar({
  terminal,
  opened,
  close,
}: Pick<Tab, "terminal"> & {
  /** Changes each time the shortcut asks for the bar. */
  opened: number;
  close: () => void;
}) {
  const [query, setQuery] = useState("");
  const [{ total, active }, setFound] = useState({ total: 0, active: -1 });
  const input = useRef<HTMLInputElement>(null);
  useEffect(() => {
    input.current!.focus();
    input.current!.select();
  }, [opened]);
  // The bar has the focus, and some themes dim a selection without it. Here it marks the match.
  useEffect(() => {
    const { options } = terminal.current ?? {};
    if (!options) return;
    const { theme } = options;
    const marked = { ...theme, selectionInactiveBackground: theme?.selectionBackground };
    options.theme = marked;
    return () => {
      if (options.theme === marked) options.theme = theme;
    };
  }, []);

  function show(matches: Match[], index: number) {
    const term = terminal.current;
    if (index >= 0) reveal(term!, matches[index]);
    else if (active >= 0) term?.clearSelection();
    setFound({ total: matches.length, active: index });
  }
  const search = (text: string) => (terminal.current ? findMatches(terminal.current, text) : []);
  function change(text: string) {
    setQuery(text);
    const matches = search(text);
    // The newest match first, nearest the prompt.
    show(matches, matches.length - 1);
  }
  /** Searches again, since output adds and moves matches. The selection moves with its text. */
  function step(by: 1 | -1) {
    const matches = search(query);
    show(matches, nextMatch(matches, terminal.current?.getSelectionPosition()?.start, by));
  }
  function leave() {
    // With a match still selected, the next Ctrl+C would copy instead of interrupt.
    if (active >= 0) terminal.current?.clearSelection();
    close();
    terminal.current?.focus();
  }
  return (
    <div
      className="chat-find term-find row"
      role="search"
      aria-label="Find in terminal"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        leave();
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label="Find in terminal"
        placeholder="Find in terminal"
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(e) => change(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }}
      />
      <small data-empty={!!query.trim() && !total} aria-live="polite">
        {query.trim() && active + 1 + "/" + total}
      </small>
      <button data-tip aria-label="Previous match" disabled={!total} onClick={() => step(-1)}>
        <ChevronUp />
      </button>
      <button data-tip aria-label="Next match" disabled={!total} onClick={() => step(1)}>
        <ChevronDown />
      </button>
      <button data-tip aria-label="Close find" onClick={leave}>
        <X />
      </button>
    </div>
  );
}
