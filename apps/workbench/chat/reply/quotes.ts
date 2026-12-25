import { useEffect, useRef, type RefObject } from "react";
import { flushSync } from "react-dom";
import type { Message } from "../../../../packages/protocol";
import type { QuoteMention } from "../../../../packages/protocol/mentions";
import { countIn, matchesIn, pattern, rangeOf, reveal } from "./find";

const opened = "wcb:open-quote";
/** Asks the conversation around a quote's chip to show where the quote is from. */
export const openQuote = (chip: Element, quote: QuoteMention) =>
  chip.dispatchEvent(new CustomEvent(opened, { bubbles: true, detail: quote }));

export const quoteTip = ({ text }: QuoteMention) =>
  text.length > 300 ? text.slice(0, 299).trimEnd() + "…" : text;

const highlight = "chat-quoted";
let fade: ReturnType<typeof setTimeout>;
function mark(range: Range) {
  clearTimeout(fade);
  CSS.highlights.set(highlight, new Highlight(range));
  fade = setTimeout(() => CSS.highlights.delete(highlight), 2000);
}

/** The reply that holds a quote: the one it was taken from, or the last with its first words. */
export function sourceOf(messages: Message[], { message, text }: QuoteMention) {
  const start = pattern(text.trim().split("\n")[0].split(/\s+/).slice(0, 8).join(" "));
  const holds = (item?: Message) => item?.role === "assistant" && !!start && countIn(item, start) > 0;
  return holds(messages[message]) ? message : messages.findLastIndex(holds);
}

type Conversation = {
  log: RefObject<HTMLDivElement | null>;
  messages: Message[];
  /** The first message that is rendered. */
  start: number;
  /** Renders the messages from this one on. */
  load: (from: number) => void;
  missing: () => void;
};
function show({ log, messages, start, load }: Conversation, quote: QuoteMention) {
  const found = sourceOf(messages, quote);
  // Its Markdown can hide the words, so the place it was taken from is searched as shown.
  const index = found < 0 ? quote.message : found;
  if (index < start) flushSync(() => load(index));
  const view = log.current!;
  const reply = view.querySelector(`.chat-agent[data-message="${index}"]`);
  const words = pattern(quote.text);
  if (!reply || !words) return false;
  const [match] = matchesIn(reply, new RegExp(words.source.replaceAll("\\s+", "[\\s\\0]+"), "giu"));
  if (match) {
    reveal(view, match);
    mark(rangeOf(match));
  } else if (found >= 0) reply.scrollIntoView({ block: "start" });
  return !!match || found >= 0;
}

/** Goes to the source of a quote when its chip is clicked, in a message or in the message box. */
export function useQuoteSources(conversation: Conversation) {
  const latest = useRef(conversation);
  latest.current = conversation;
  useEffect(() => {
    const chat = conversation.log.current!.closest(".agent-chat")!;
    const listener = (e: Event) => {
      if (!show(latest.current, (e as CustomEvent<QuoteMention>).detail)) latest.current.missing();
    };
    chat.addEventListener(opened, listener);
    return () => chat.removeEventListener(opened, listener);
  }, []);
}
