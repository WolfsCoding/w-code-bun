import { useEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { BrowserTab, Found } from "../../../packages/browser/types";
import { browser } from "./client";

/** Finds text on the page. `asked` counts the shortcut, which takes the focus back to the field. */
export function FindBar({
  tab,
  asked,
  tiny,
  close,
}: {
  tab: BrowserTab;
  asked: number;
  tiny: boolean;
  close: () => void;
}) {
  const { id, loading, url } = tab;
  const field = useRef<HTMLInputElement>(null);
  const [query, setQuery] = useState("");
  const [found, setFound] = useState<Found & { query: string }>();
  const find = (step: -1 | 0 | 1) => browser.send({ type: "find", tab: id, query, step });
  useEffect(() => field.current!.select(), [asked]);
  useEffect(() => {
    const stop = browser.listen(
      (event) => event.type === "found" && event.tab === id && setFound(event),
    );
    return () => {
      stop();
      browser.send({ type: "find", tab: id, query: "", step: 0 });
    };
  }, [id]);
  // A page that is opened or loaded again has no marks yet.
  useEffect(() => {
    if (!loading) browser.send({ type: "find", tab: id, query, step: 0 });
  }, [id, query, loading, url]);
  const shown = query.trim() && found?.query === query ? found : undefined;
  return (
    <div
      className="wb-find popup"
      role="search"
      aria-label="Find on page"
      onKeyDown={(e) => {
        if (e.nativeEvent.isComposing) return;
        if (e.key === "Escape") close();
        else if (e.key === "Enter" && e.target === field.current) find(e.shiftKey ? -1 : 1);
        else return;
        e.preventDefault();
        e.stopPropagation();
      }}
    >
      <input
        ref={field}
        autoFocus
        aria-label="Find on page"
        placeholder="Find on page"
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
      />
      <span role="status" data-none={shown?.total === 0 || undefined}>
        {shown && `${shown.active}/${shown.total}${shown.total === 1000 ? "+" : ""}`}
      </span>
      {!tiny && (
        <>
          <button data-tip aria-label="Previous match" disabled={!shown?.total} onClick={() => find(-1)}>
            <ChevronUp />
          </button>
          <button data-tip aria-label="Next match" disabled={!shown?.total} onClick={() => find(1)}>
            <ChevronDown />
          </button>
        </>
      )}
      <button data-tip aria-label="Close find" onClick={close}>
        <X />
      </button>
    </div>
  );
}
