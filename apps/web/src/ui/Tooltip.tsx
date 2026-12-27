import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";
import { place } from "./popover";
import { Keys } from "./Keys";
import "./ui.css";

const OPEN_DELAY = 600;
const REOPEN_WINDOW = 400;
const LONGEST = 1000;

type Tip = {
  anchor: HTMLElement;
  text: string;
  keys: string[];
  instant: boolean;
  card?: ReactNode;
};
/** What an element shows beside it in place of its `data-tip`, whose changes still refresh it. */
export const tipCards = new WeakMap<HTMLElement, ReactNode>();

// React renders a bare `data-tip` as "true", the DOM as "".
const named = (anchor: HTMLElement) => anchor.dataset.tip === "true" || anchor.dataset.tip === "";

function read(anchor: HTMLElement) {
  const text = (named(anchor) ? anchor.getAttribute("aria-label") : anchor.dataset.tip)?.trim();
  if (!text) return;
  const keys = anchor.dataset.tipKeys ?? anchor.getAttribute("aria-keyshortcuts");
  return {
    text: text.slice(0, LONGEST),
    keys: keys?.split(" ") ?? [],
    card: tipCards.get(anchor),
  };
}

function find(event: Event) {
  for (const node of event.composedPath()) {
    if (!(node instanceof HTMLElement)) continue;
    // Markdown links and the file tree library set a title of their own.
    if (node.title) {
      node.dataset.tip = node.title;
      node.removeAttribute("title");
    }
    if (read(node)) return node;
  }
}

/**
 * The one tooltip of the workbench. An element opts in with `data-tip="Text"`, or with a bare
 * `data-tip` to show its aria-label. Its aria-keyshortcuts become the shortcut hint, or its
 * `data-tip-keys` when the shortcut does not do the same as the element. It shows
 * above the element, or beside it with `data-tip-side="right"`.
 */
export function Tooltip() {
  const popup = useRef<HTMLDivElement>(null);
  const [tip, show] = useState<Tip>();
  const anchor = tip?.anchor;

  useEffect(() => {
    let hovered: HTMLElement | undefined;
    let open = false;
    let closed = -REOPEN_WINDOW;
    let navigating = false;
    let timer: ReturnType<typeof setTimeout> | undefined;
    function hide() {
      clearTimeout(timer);
      if (open) closed = performance.now();
      open = false;
      show(undefined);
    }
    // What appears under a still pointer after a key or press must wait the full delay.
    function dismiss() {
      hide();
      closed = -REOPEN_WINDOW;
    }
    function reveal(anchor: HTMLElement, instant: boolean) {
      const content = anchor.isConnected && read(anchor);
      if (!content) return;
      open = true;
      show({ anchor, instant, ...content });
    }
    const listeners = new AbortController();
    const { signal } = listeners;
    const capture = { capture: true, signal };
    // Bubble phase, so an element can still set its own data-tip on pointerover.
    window.addEventListener(
      "pointerover",
      (event) => {
        if (event.pointerType === "touch") return;
        const next = find(event);
        if (next === hovered) return;
        hovered = next;
        hide();
        if (!next || event.buttons) return;
        const instant = performance.now() - closed < REOPEN_WINDOW;
        timer = setTimeout(() => reveal(next, instant), instant ? 0 : OPEN_DELAY);
      },
      { signal },
    );
    window.addEventListener(
      "pointerout",
      (event) => {
        if (event.relatedTarget) return;
        hovered = undefined;
        hide();
      },
      { signal },
    );
    window.addEventListener(
      "focusin",
      (event) => {
        const target = event.composedPath()[0];
        if (!navigating || !(target instanceof HTMLElement) || !target.matches(":focus-visible")) return;
        const next = find(event);
        hide();
        if (next) reveal(next, true);
      },
      { signal },
    );
    window.addEventListener("focusout", hide, { signal });
    window.addEventListener("blur", hide, { signal });
    window.addEventListener(
      "pointerdown",
      () => {
        navigating = false;
        dismiss();
      },
      capture,
    );
    // Only moving focus shows a tooltip. Opening or closing a popup with a key must not.
    window.addEventListener(
      "keydown",
      (event) => {
        navigating = /^(Tab|Arrow|Home|End)/.test(event.key);
        dismiss();
      },
      capture,
    );
    return () => {
      clearTimeout(timer);
      listeners.abort();
    };
  }, []);

  useEffect(() => {
    if (!anchor) return;
    const root = anchor.getRootNode();
    const refresh = () =>
      show((tip) => {
        // The tip may have moved on before this observer is gone.
        if (tip?.anchor !== anchor) return tip;
        const content = anchor.isConnected && read(anchor);
        if (!content) return;
        return tip.text === content.text ? tip : { anchor, instant: true, ...content };
      });
    const observer = new MutationObserver(refresh);
    observer.observe(root, {
      subtree: true,
      childList: true,
      attributeFilter: ["data-tip", "aria-label"],
    });
    const scroll = (event: Event) => {
      if (event.target instanceof Node && event.target.contains(anchor)) show(undefined);
    };
    document.addEventListener("scroll", scroll, true);
    const described = anchor.getAttribute("aria-describedby");
    // The accessible name needs no second reading.
    if (!named(anchor))
      anchor.setAttribute("aria-describedby", (described ? described + " " : "") + "wc-tooltip");
    return () => {
      observer.disconnect();
      document.removeEventListener("scroll", scroll, true);
      if (described) anchor.setAttribute("aria-describedby", described);
      else anchor.removeAttribute("aria-describedby");
    };
  }, [anchor]);

  useLayoutEffect(() => {
    const node = popup.current;
    if (!node || !tip) return;
    // Showing it again lifts it above a dialog or popover opened since.
    node.showPopover();
    const side = tip.card || tip.anchor.dataset.tipSide === "right" ? "right" : "top";
    place(node, tip.anchor, side, tip.card ? "start" : "center");
    return () => node.hidePopover();
  }, [tip]);

  return (
    <div
      ref={popup}
      id="wc-tooltip"
      role="tooltip"
      popover="manual"
      className="wc-tooltip"
      data-instant={tip?.instant}
    >
      {tip?.card ?? tip?.text}
      {tip?.keys.map((chord) => (
        <Keys key={chord} keys={chord} />
      ))}
    </div>
  );
}
