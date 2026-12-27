import { useEffect, useState, type RefObject } from "react";
import { Quote } from "@w-code/icons";
import { quoteLink } from "@w-code/contracts/mentions";

/** The selected part of one reply, or nothing when the selection holds anything else. */
function selected(log: Element) {
  const selection = getSelection();
  if (!selection?.rangeCount || selection.isCollapsed) return;
  const range = selection.getRangeAt(0);
  const { startContainer } = range;
  const start = startContainer instanceof Element ? startContainer : startContainer.parentElement;
  const reply = start?.closest(".chat-markdown");
  if (!reply || !log.contains(reply) || reply.closest(".chat-bubble")) return;
  if (!reply.contains(range.endContainer)) {
    // Selecting a whole last paragraph ends at the start of what follows the reply.
    const rest = range.cloneRange();
    rest.setStartAfter(reply);
    if (rest.toString().trim()) return;
  }
  const text = selection.toString();
  const rect = range.getBoundingClientRect();
  const view = log.parentElement!.getBoundingClientRect();
  if (!text.trim() || rect.bottom < view.top || rect.top > view.bottom) return;
  const above = rect.top - 36;
  return {
    text,
    message: Number(reply.closest("article")!.dataset.message),
    left: Math.min(Math.max(rect.left + rect.width / 2, view.left + 48), view.right - 48),
    top: above > view.top ? above : Math.min(rect.bottom + 6, view.bottom - 36),
  };
}

/** Offers to quote the part of a reply that is selected. */
export function QuoteSelection({
  log,
  quote,
}: {
  log: RefObject<HTMLDivElement | null>;
  quote: (text: string) => void;
}) {
  const [part, setPart] = useState<ReturnType<typeof selected>>();
  useEffect(() => {
    const el = log.current!;
    let selecting = false;
    const update = () => setPart(selecting ? undefined : selected(el));
    const down = (e: PointerEvent) => {
      selecting = el.contains(e.target as Node);
    };
    const up = () => {
      if (!selecting) return;
      selecting = false;
      // The click that ends here can still clear the selection.
      requestAnimationFrame(update);
    };
    document.addEventListener("selectionchange", update);
    document.addEventListener("pointerdown", down);
    document.addEventListener("pointerup", up);
    document.addEventListener("pointercancel", up);
    el.addEventListener("scroll", update);
    return () => {
      document.removeEventListener("selectionchange", update);
      document.removeEventListener("pointerdown", down);
      document.removeEventListener("pointerup", up);
      document.removeEventListener("pointercancel", up);
      el.removeEventListener("scroll", update);
    };
  }, []);
  if (!part) return null;
  return (
    <button
      className="chat-quote"
      aria-label="Quote selection in message"
      style={{ left: part.left, top: part.top }}
      onMouseDown={(e) => e.preventDefault()}
      onClick={() => {
        getSelection()?.removeAllRanges();
        setPart(undefined);
        quote(quoteLink(part.text, part.message));
      }}
    >
      <Quote />
      Quote
    </button>
  );
}
