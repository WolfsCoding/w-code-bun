import { useEffect, useRef, useState, type KeyboardEvent } from "react";
import { Search, X } from "@w-code/icons";
import { groups, searchSettings, sections, type Context, type Page, type Result } from "./catalog";
import { numbered, t } from "../i18n";
import { ConnectAccount } from "../connect/SignIn";

type Props = { page: Page; context: Context; go: (page: Page, id?: string) => void };
export function Navigation({ page, context, go }: Props) {
  const input = useRef<HTMLInputElement>(null);
  const opener = useRef<HTMLButtonElement>(null);
  const [query, setQuery] = useState("");
  const [compact, expand] = useState(false);
  const [index, highlight] = useState(0);
  const searching = !!query.trim();
  const results = searching ? searchSettings(query, context) : [];
  function search(text: string) {
    setQuery(text);
    highlight(0);
    const nav = input.current?.closest("nav");
    if (nav) nav.scrollTop = 0;
  }
  function focusSearch() {
    if (matchMedia("(width < 768px)").matches) expand(true);
    input.current?.focus();
    input.current?.select();
  }
  useEffect(() => {
    const narrow = matchMedia("(width < 768px)");
    function resized() {
      // The media event can follow a slash shortcut that already opened compact search.
      if (!narrow.matches) expand(false);
      else if (document.activeElement !== input.current) search("");
    }
    narrow.addEventListener("change", resized);
    function handle(e: globalThis.KeyboardEvent) {
      if (
        e.defaultPrevented ||
        e.isComposing ||
        e.altKey ||
        !(e.target instanceof HTMLElement) ||
        e.target.closest("[data-recording], [role=alertdialog]")
      )
        return;
      const find = (e.ctrlKey || e.metaKey) && !e.shiftKey && e.key.toLowerCase() === "f";
      const slash =
        e.key === "/" &&
        !e.ctrlKey &&
        !e.metaKey &&
        !e.target.matches("input,textarea,[contenteditable]");
      if (find || slash) {
        e.preventDefault();
        focusSearch();
      }
    }
    window.addEventListener("keydown", handle);
    return () => {
      narrow.removeEventListener("change", resized);
      window.removeEventListener("keydown", handle);
    };
  }, []);
  useEffect(() => {
    if (compact) input.current?.focus();
  }, [compact]);
  function choose({ page, id }: Result) {
    go(page, id);
    if (compact) {
      expand(false);
      search("");
    }
  }
  function keys(e: KeyboardEvent<HTMLElement>) {
    if (e.nativeEvent.isComposing || e.altKey || e.ctrlKey || e.metaKey) return;
    if (e.key === "Escape" && (query || compact)) {
      e.preventDefault();
      e.stopPropagation();
      if (query) {
        search("");
        input.current?.focus();
      } else {
        expand(false);
        requestAnimationFrame(() => opener.current?.focus());
      }
      return;
    }
    if (e.target === input.current && results.length) {
      if (e.key === "Enter") {
        e.preventDefault();
        choose(results[index]);
      }
      if (e.key === "ArrowDown" || e.key === "ArrowUp") {
        e.preventDefault();
        const next = (index + (e.key === "ArrowDown" ? 1 : -1) + results.length) % results.length;
        highlight(next);
        document.getElementById("match-" + results[next].id)?.scrollIntoView({ block: "nearest" });
      }
    } else if (e.target instanceof HTMLElement && e.target.hasAttribute("data-section")) {
      const buttons = [...e.currentTarget.querySelectorAll<HTMLButtonElement>("[data-section]")];
      const i = buttons.indexOf(e.target as HTMLButtonElement);
      const next = (
        { ArrowUp: i - 1, ArrowDown: i + 1, Home: 0, End: buttons.length - 1 } as Record<string, number>
      )[e.key];
      if (next !== undefined) {
        e.preventDefault();
        buttons[Math.max(0, Math.min(next, buttons.length - 1))]?.focus();
      }
    }
  }
  return (
    <nav
      className={"pref-nav scroll" + (compact ? " expanded" : "")}
      aria-label={t("Settings sections")}
      onKeyDown={keys}
    >
      <button className="pref-find" ref={opener} aria-label={t("Search settings")} onClick={focusSearch}>
        <Search />
      </button>
      <div className="pref-search">
        <Search />
        <input
          role="combobox"
          aria-label={t("Search settings")}
          placeholder={t("Search settings")}
          autoComplete="off"
          ref={input}
          aria-expanded={!!results.length}
          aria-controls={results.length ? "pref-results" : undefined}
          aria-activedescendant={results[index] ? "match-" + results[index].id : undefined}
          value={query}
          onChange={(e) => search(e.target.value)}
        />
        {query || compact ? (
          <button
            aria-label={t("Clear settings search")}
            onClick={() => {
              if (!query) expand(false);
              search("");
              input.current?.focus();
            }}
          >
            <X />
          </button>
        ) : (
          <kbd>/</kbd>
        )}
      </div>
      {searching ? (
        results.length ? (
          <div id="pref-results" role="listbox" aria-label={t("Settings search results")}>
            {results.map((item, i) => {
              const Icon = sections[item.page];
              return (
                <button
                  key={item.id}
                  id={"match-" + item.id}
                  role="option"
                  aria-selected={index === i}
                  tabIndex={-1}
                  onMouseMove={() => highlight(i)}
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => choose(item)}
                >
                  <Icon />
                  <span className="clip">
                    {numbered(item.title)}
                    <small>{t(item.page)}</small>
                  </span>
                </button>
              );
            })}
          </div>
        ) : (
          <p role="status">{t("No settings found")}</p>
        )
      ) : (
        groups.map(({ label, hidden, pages }) => (
          <div key={label} role="group" aria-label={t(label)}>
            {!hidden && <h3>{t(label)}</h3>}
            {pages.map((section) => {
              const Icon = sections[section];
              return (
                <button
                  key={section}
                  aria-label={t(section)}
                  data-section={section}
                  data-tip={t(section)}
                  aria-current={page === section ? "page" : undefined}
                  onClick={() => {
                    go(section);
                    expand(false);
                  }}
                >
                  <Icon />
                  <span className="clip">{t(section)}</span>
                </button>
              );
            })}
          </div>
        ))
      )}
      <div className="wc-account-slot">
        <ConnectAccount label />
      </div>
    </nav>
  );
}
