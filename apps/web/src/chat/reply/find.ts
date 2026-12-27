import type { Message } from "@w-code/contracts";
import { saidDuring } from "@w-code/contracts/sent";

/** `message` is the index of the message whose match shows first. */
export type FindTarget = { thread: string; message: number; text: string };
let target: FindTarget | undefined;
const waiting = new Set<() => void>();
/** Opens find on a text in one message of a thread, now or as soon as the thread shows. */
export function findAt(next: FindTarget) {
  target = next;
  for (const take of waiting) take();
}
/** Hands the wanted target to the thread it is for, and only once. */
export function onFindAt(thread: string, open: (target: FindTarget) => void) {
  function take() {
    if (target?.thread !== thread) return;
    const wanted = target;
    target = undefined;
    open(wanted);
  }
  take();
  waiting.add(take);
  return () => void waiting.delete(take);
}

/** Ignores case, and takes any run of spaces and line breaks for a space. */
export function pattern(query: string) {
  const words = query.trim().split(/\s+/).filter(Boolean);
  if (!words.length) return;
  return new RegExp(
    words.map((word) => word.replace(/[\\^$.*+?()[\]{}|/]/g, "\\$&")).join("\\s+"),
    "giu",
  );
}

/** What people and agents wrote in a message. Tool calls are left out, as in the rendered search. */
function written(message: Message) {
  if (message.role === "error") return "";
  return [...saidDuring(message).map((item) => item.text), message.text].join("\0");
}
/** Roughly the text Markdown shows, for messages that are not rendered yet. */
export const plain = (markdown: string) =>
  markdown.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1").replace(/\*\*|~~|`+|^#{1,6} /gm, "");

const texts = new WeakMap<Message, string>();
export function countIn(message: Message, find: RegExp) {
  let text = texts.get(message);
  if (text === undefined) texts.set(message, (text = plain(written(message))));
  return text.match(find)?.length ?? 0;
}

const parts = ".chat-markdown";
const skipped =
  ".chat-code > .row, .chat-diagram-pending, .chat-image-missing, section[data-footnotes] > h2, dialog";
const blocks = new Set("p li h1 h2 h3 h4 h5 h6 td th pre blockquote section text div".split(" "));

/** The text of a message, and where each piece of it is. */
function read(part: Element) {
  const nodes: { node: Text; at: number }[] = [];
  let text = "";
  const walk = (parent: Element) => {
    for (const child of parent.childNodes) {
      if (child instanceof Text) {
        nodes.push({ node: child, at: text.length });
        text += child.data;
      } else if (child instanceof Element && !child.matches(skipped)) {
        // A match never runs from one paragraph or cell into the next.
        const edge = child.localName === "br" ? "\n" : blocks.has(child.localName) ? "\0" : "";
        text += edge;
        walk(child);
        text += edge;
      }
    }
  };
  walk(part);
  return { text, nodes };
}

/** The matches in the rendered conversation, in reading order. */
export function matchesIn(log: Element, find: RegExp): StaticRange[] {
  const found: StaticRange[] = [];
  for (const part of log.querySelectorAll(parts)) {
    const { text, nodes } = read(part);
    let first = 0;
    for (const match of text.matchAll(find)) {
      const end = match.index + match[0].length;
      while (nodes[first + 1]?.at <= match.index) first++;
      let final = first;
      while (nodes[final + 1]?.at < end) final++;
      const inside = (index: number, offset: number) => ({
        node: nodes[index].node,
        offset: Math.min(offset - nodes[index].at, nodes[index].node.data.length),
      });
      const from = inside(first, match.index);
      const to = inside(final, end);
      found.push(
        new StaticRange({
          startContainer: from.node,
          startOffset: from.offset,
          endContainer: to.node,
          endOffset: to.offset,
        }),
      );
    }
  }
  return found;
}

export function rangeOf({ startContainer, startOffset, endContainer, endOffset }: StaticRange) {
  const range = document.createRange();
  range.setStart(startContainer, startOffset);
  range.setEnd(endContainer, endOffset);
  return range;
}

/** Opens what hides a match and scrolls it into the middle of the log unless it is in view. */
export function reveal(log: Element, match: StaticRange) {
  const from = match.startContainer.parentElement!;
  for (let at: Element | null = from; at && at !== log; at = at.parentElement)
    if (at instanceof HTMLDetailsElement) at.open = true;
  from.closest(".folded")?.parentElement?.querySelector<HTMLElement>(":scope > button")?.click();
  const range = rangeOf(match);
  const sent = from.closest(".chat-from > .scroll");
  if (sent) sent.scrollTop += range.getBoundingClientRect().top - sent.getBoundingClientRect().top;
  const view = log.parentElement!.getBoundingClientRect();
  // A wide table or line of code scrolls sideways in a box of its own.
  for (let at: Element | null = from; at && at !== log; at = at.parentElement) {
    if (at.scrollWidth <= at.clientWidth) continue;
    const box = at.getBoundingClientRect();
    const rect = range.getBoundingClientRect();
    if (rect.left < box.left || rect.right > box.right)
      at.scrollLeft += rect.left - box.left - at.clientWidth / 2;
  }
  const rect = range.getBoundingClientRect();
  if (rect.top < view.top + 48 || rect.bottom > view.bottom - 24)
    log.scrollTop += rect.top - view.top - view.height / 2;
}
