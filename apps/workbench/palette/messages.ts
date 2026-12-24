// Finding threads by what was written in them follows T3 Code's ThreadSearch.ts and
// findForMessageMatch. See licenses/t3code.txt.
import { useEffect, useState } from "react";
import type { Message, Thread } from "../../../packages/protocol";
import { plain } from "../chat/reply/find";
import {
  isWide,
  locate,
  lower,
  parseQuery,
  spansOf,
  together,
  WHOLE,
  type Query,
  type Span,
} from "./match";

export type MessageHit = {
  /** Its index in the thread. */
  message: number;
  /** Who wrote it, and the text around the match. */
  excerpt: string;
  spans: Span[];
  /** What to look for in the thread to get to the match. */
  find: string;
  /** Up to 1 for whole words, and above it when they stand together as typed. */
  quality: number;
  at?: number;
};

const TOGETHER = 0.25;
const lead = 20;
const length = 180;

// One or two letters are in nearly every message. They narrow a search and never start one.
const counts = (word: string) => word.length > 2 || (word.length === 2 && isWide(word));
export const searchesMessages = (query: Query) => query.words.some(counts);

function excerptOf(text: string, start: number) {
  let from = Math.max(0, start - lead);
  if (from) {
    const space = text.slice(from, start).search(/\s/);
    if (space >= 0) from += space + 1;
  }
  const part = text.slice(from, from + length).replace(/\s+/g, " ");
  return (from ? "…" : "") + part;
}

function matchText(text: string, markdown: boolean, query: Query) {
  // Most messages end here, before anything is made readable.
  const raw = lower(text);
  if (!query.words.every((word) => raw.includes(word))) return;
  const shown = markdown ? plain(text) : text;
  const folded = markdown ? lower(shown) : raw;
  let quality = WHOLE;
  let longest: (Span & { word: string }) | undefined;
  for (const word of query.words) {
    const found = locate(shown, folded, word);
    if (!found) return;
    if (!counts(word)) continue;
    quality = Math.min(quality, found.quality);
    if (word.length > (longest?.word.length ?? 0)) longest = { ...found, word };
  }
  const phrase = together(shown, folded, query);
  if (query.exact && !phrase) return;
  const span = phrase ?? longest!;
  return {
    quality: quality + (phrase && query.words.length > 1 ? TOGETHER : 0),
    find: shown.slice(span.start, span.end).replace(/\s+/g, " "),
    excerpt: () => excerptOf(shown, span.start),
  };
}

/** The best match in a thread, and of equal ones the latest. */
function search(messages: Message[], query: Query): MessageHit | undefined {
  const top = WHOLE + (query.words.length > 1 ? TOGETHER : 0);
  let best:
    { index: number; user: boolean; match: NonNullable<ReturnType<typeof matchText>> } | undefined;
  for (let index = messages.length - 1; index >= 0; index--) {
    const { role, text, workMessages = [] } = messages[index];
    if (role === "error") continue;
    const texts = [{ text, steer: role === "user" }, ...workMessages.toReversed()];
    for (const { text, steer: user = false } of texts) {
      const match = matchText(text, !user, query);
      if (match && match.quality > (best?.match.quality ?? 0)) best = { index, user, match };
      if (best?.match.quality === top) break;
    }
    if (best?.match.quality === top) break;
  }
  if (!best) return;
  const { index, user, match } = best;
  const author = user ? "You: " : "Agent: ";
  const excerpt = match.excerpt();
  return {
    message: index,
    excerpt: author + excerpt,
    spans: spansOf(excerpt, query).map(({ start, end }) => ({
      start: start + author.length,
      end: end + author.length,
    })),
    find: match.find,
    quality: match.quality,
    at: messages[index].createdAt,
  };
}

// The last search of each conversation. Only the ones that changed are read again.
const searched = new WeakMap<Message[], { key: string; hit?: MessageHit }>();
export function searchThread({ messages }: Pick<Thread, "messages">, query: Query) {
  const key = (query.exact ? '"' : "") + query.phrase;
  let last = searched.get(messages);
  if (last?.key !== key) searched.set(messages, (last = { key, hit: search(messages, query) }));
  return last.hit;
}

export type MessageHits = ReadonlyMap<string, MessageHit>;
const none: MessageHits = new Map();

/** Reads the threads a few milliseconds at a time, so typing goes on. Undefined once it is not `live`. */
export async function searchThreads(
  threads: Thread[],
  query: Query,
  live: () => boolean,
): Promise<MessageHits | undefined> {
  if (!searchesMessages(query)) return none;
  const hits = new Map<string, MessageHit>();
  let until = performance.now() + 8;
  for (const thread of threads) {
    if (performance.now() > until) {
      await new Promise((done) => setTimeout(done));
      if (!live()) return;
      until = performance.now() + 8;
    }
    const hit = searchThread(thread, query);
    if (hit) hits.set(thread.id, hit);
  }
  return hits;
}

/** The threads whose messages match `text`. The hits of the last text stay until the new ones are there. */
export function useMessageHits(threads: Thread[], text: string) {
  const [found, show] = useState({ text: "", hits: none });
  useEffect(() => {
    let live = true;
    void searchThreads(threads, parseQuery(text), () => live).then(
      (hits) =>
        hits &&
        live &&
        show((old) => (hits.size || old.text !== text || old.hits.size ? { text, hits } : old)),
    );
    return () => {
      live = false;
    };
  }, [threads, text]);
  return { hits: text.trim() ? found.hits : none, searching: found.text !== text };
}
