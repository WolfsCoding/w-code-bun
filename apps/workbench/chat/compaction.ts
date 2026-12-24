import { useSyncExternalStore } from "react";
import type { Thread } from "../../../packages/protocol";
import { shortTokens } from "./context";

// The limits of T3 Code's contextWindow.ts. Below this size reading everything again is cheap.
const minTokens = 200_000;
/** Claude's hour with some slack, for when it did not say how long it keeps its cache. */
const unknownCache = 70 * 60_000;

/** When Claude no longer has a long conversation in its cache and pays to read all of it again. */
export function staleContext(thread: Pick<Thread, "provider" | "sessionId" | "fresh" | "messages">) {
  if (thread.provider !== "claude" || !thread.sessionId || thread.fresh) return;
  const { messages } = thread;
  const last = messages.findLastIndex((message) => message.context);
  const { context, finishedAt } = messages[last] ?? {};
  if (!context || !finishedAt || context.used < minTokens) return;
  if (last < messages.findLastIndex((message) => message.fresh)) return;
  return { tokens: shortTokens(context.used), at: finishedAt + (context.cache ?? unknownCache) };
}

/** A typed `/compact` is already the compaction. */
export const isCompact = (text: string) => /^\s*\/compact(\s|$)/i.test(text);

function clock(tick: () => void) {
  const timer = setInterval(tick, 30_000);
  return () => clearInterval(timer);
}

/** The size of the conversation while the next message had better compact it first. */
export function useStaleContext(thread: Thread, on: boolean) {
  const stale = on ? staleContext(thread) : undefined;
  const due = useSyncExternalStore(clock, () => !!stale && stale.at <= Date.now());
  return due ? stale?.tokens : undefined;
}
