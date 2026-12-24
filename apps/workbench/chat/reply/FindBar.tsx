import { useEffect, useLayoutEffect, useMemo, useRef, useState, type RefObject } from "react";
import { ChevronDown, ChevronUp, X } from "lucide-react";
import type { Message } from "../../../../packages/protocol";
import { commandOf } from "../../../../packages/preferences/keys";
import { countIn, matchesIn, onFindAt, pattern, rangeOf, reveal, type FindTarget } from "./find";

const names = ["chat-find", "chat-find-active"] as const;
const clear = () => names.forEach((name) => CSS.highlights.delete(name));

/** Whether a press of the Find shortcut is for the conversation and not for a panel with its own. */
function forConversation(e: KeyboardEvent, log: Element) {
  return (
    commandOf(e) === "find" &&
    !e.defaultPrevented &&
    log.checkVisibility() &&
    !document.querySelector("dialog[open], .pulls, :popover-open:not([role=tooltip])") &&
    !(e.target instanceof Element && e.target.closest(".editor-pane, .explorer, .issues-page"))
  );
}

type FindProps = {
  thread: string;
  log: RefObject<HTMLDivElement | null>;
  messages: Message[];
  busy: string;
  /** The first message that is rendered. */
  start: number;
  /** Renders the messages from this one on. */
  load: (from: number) => void;
};

/** Find in thread. It stays out of the page until its shortcut is pressed or a search result opens it. */
export function Find(props: FindProps) {
  const [opened, open] = useState(0);
  const [target, aim] = useState<FindTarget>();
  const back = useRef<Element | null>(null);
  useEffect(
    () =>
      onFindAt(props.thread, (next) => {
        back.current = document.activeElement;
        aim(next);
        open((times) => times + 1);
      }),
    [props.thread],
  );
  useEffect(() => {
    const listener = (e: KeyboardEvent) => {
      if (!props.log.current || !forConversation(e, props.log.current)) return;
      e.preventDefault();
      if (!document.activeElement?.closest(".chat-find")) back.current = document.activeElement;
      open((times) => times + 1);
    };
    window.addEventListener("keydown", listener);
    return () => window.removeEventListener("keydown", listener);
  }, []);
  if (!opened) return null;
  return (
    <FindBar
      key={target && JSON.stringify(target)}
      {...props}
      target={target}
      opened={opened}
      close={() => {
        open(0);
        aim(undefined);
        if (back.current instanceof HTMLElement) back.current.focus({ preventScroll: true });
      }}
    />
  );
}

/** Where a step goes once the earlier messages it needs are rendered. */
type Pending = { to: "first" } | { to: "before"; matches: number } | { to: "message"; index: number };

function FindBar({
  log,
  messages,
  busy,
  start,
  load,
  target,
  opened,
  close,
}: FindProps & { target?: FindTarget; opened: number; close: () => void }) {
  const [query, setQuery] = useState("");
  const [matches, setMatches] = useState<StaticRange[]>([]);
  const [active, setActive] = useState(0);
  const input = useRef<HTMLInputElement>(null);
  const pending = useRef<Pending>(undefined);
  const find = useMemo(() => pattern(query), [query]);
  const earlier = useMemo(
    () => (find ? messages.slice(0, start).map((message) => countIn(message, find)) : []),
    // The messages before the first rendered one are finished.
    [find, start, messages[0]],
  );
  const hidden = earlier.reduce((sum, count) => sum + count, 0);
  const total = hidden + matches.length;

  useEffect(() => {
    input.current!.focus();
    input.current!.select();
  }, [opened]);
  useEffect(() => {
    if (target) {
      pending.current = { to: "message", index: target.message };
      setQuery(target.text);
    }
    return clear;
  }, []);

  function show(found: StaticRange[], index: number) {
    setActive(index);
    if (found[index]) reveal(log.current!, found[index]);
  }
  function showMessage(found: StaticRange[], message: number) {
    const row = log.current!.querySelector(`[data-message="${message}"]`);
    const index = found.findIndex((match) => row?.contains(match.startContainer));
    show(found, Math.max(0, index < 0 ? found.length - 1 : index));
  }
  // A new query starts at the first match from what is on screen.
  useLayoutEffect(() => {
    const el = log.current!;
    const found = find ? matchesIn(el, find) : [];
    setMatches(found);
    const wanted = pending.current;
    if (find && wanted?.to === "message") {
      // Once its message is rendered, the effect below goes there.
      if (wanted.index < start) return load(wanted.index);
      pending.current = undefined;
      return showMessage(found, wanted.index);
    }
    if (!found.length) {
      if (hidden) goBefore(0);
      return;
    }
    const { top } = el.getBoundingClientRect();
    const next = found.findIndex((match) => rangeOf(match).getBoundingClientRect().bottom > top);
    show(found, next < 0 ? found.length - 1 : next);
  }, [find]);
  // Earlier messages arrive above the matches, so the current one is counted from the end.
  useLayoutEffect(() => {
    if (!find) return;
    const found = matchesIn(log.current!, find);
    const step = pending.current;
    pending.current = undefined;
    setMatches(found);
    if (!step) return setActive(Math.max(0, active + found.length - matches.length));
    if (step.to === "message") return showMessage(found, step.index);
    if (step.to === "first") return found.length ? show(found, 0) : undefined;
    const before = found.length - step.matches - 1;
    if (before >= 0) show(found, before);
    else if (hidden) goBefore(step.matches);
  }, [start]);
  // Text that streams in is searched a few times a second, not with every piece.
  const late = useRef<ReturnType<typeof setTimeout>>(undefined);
  useEffect(() => {
    if (!find) return;
    late.current ??= setTimeout(() => {
      late.current = undefined;
      const found = matchesIn(log.current!, find);
      setMatches(found);
      setActive((index) => Math.max(0, Math.min(index, found.length - 1)));
    }, 250);
  }, [messages, busy]);
  useEffect(
    () => () => {
      clearTimeout(late.current);
      late.current = undefined;
    },
    [find],
  );
  useEffect(() => {
    CSS.highlights.set(names[0], new Highlight(...matches.filter((_, index) => index !== active)));
    const current = new Highlight(...matches.slice(active, active + 1));
    current.priority = 1;
    CSS.highlights.set(names[1], current);
  }, [matches, active]);

  function goBefore(rendered: number) {
    pending.current = { to: "before", matches: rendered };
    load(earlier.findLastIndex((count) => count > 0));
  }
  function step(by: 1 | -1) {
    if (!total) return;
    const next = active + by;
    if (matches[next]) return show(matches, next);
    if (!hidden) return show(matches, (next + matches.length) % matches.length);
    if (by === -1) return goBefore(matches.length);
    pending.current = { to: "first" };
    load(earlier.findIndex((count) => count > 0));
  }
  const label = find ? (total ? hidden + active + 1 : 0) + "/" + total : "";
  return (
    <div
      className="chat-find row"
      role="search"
      aria-label="Find in thread"
      onKeyDown={(e) => {
        if (e.key !== "Escape" || e.nativeEvent.isComposing) return;
        e.preventDefault();
        e.stopPropagation();
        close();
      }}
    >
      <input
        ref={input}
        type="text"
        aria-label="Find in thread"
        placeholder="Find in thread"
        maxLength={200}
        spellCheck={false}
        autoComplete="off"
        value={query}
        onChange={(e) => setQuery(e.target.value)}
        onKeyDown={(e) => {
          if (e.key !== "Enter" || e.nativeEvent.isComposing) return;
          e.preventDefault();
          step(e.shiftKey ? -1 : 1);
        }}
      />
      <small
        data-empty={!!find && !total}
        // Counts that change while a reply streams in stay quiet.
        aria-live={busy ? "off" : "polite"}
      >
        {label}
      </small>
      <button data-tip aria-label="Previous match" disabled={!total} onClick={() => step(-1)}>
        <ChevronUp />
      </button>
      <button data-tip aria-label="Next match" disabled={!total} onClick={() => step(1)}>
        <ChevronDown />
      </button>
      <button data-tip aria-label="Close find" onClick={close}>
        <X />
      </button>
    </div>
  );
}
