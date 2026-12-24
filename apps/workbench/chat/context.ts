import type { Thread } from "../../../packages/protocol";

const short = new Intl.NumberFormat("en-US", { notation: "compact", maximumFractionDigits: 1 });
export const shortTokens = (tokens: number) => short.format(tokens);
const full = (tokens: number) => tokens.toLocaleString("en-US");

/** How full the context window of the thread's session is. Nothing before the agent said so. */
export function contextOf(thread: Pick<Thread, "messages" | "sessionId" | "fresh">) {
  if (!thread.sessionId || thread.fresh) return;
  const cleared = thread.messages.findLastIndex((message) => message.fresh);
  const seen = thread.messages
    .slice(Math.max(0, cleared))
    .flatMap((message) => (message.context ? [message.context] : []));
  const used = seen.at(-1)?.used;
  if (used === undefined) return;
  // Claude names the size only at the end of a turn. Until then the last one still holds.
  const window = seen.findLast((context) => context.window)?.window;
  if (!window) return { label: shortTokens(used), tip: `Context: ${full(used)} tokens used` };
  const percent = Math.min(100, Math.round((used / window) * 100));
  return {
    percent,
    label: percent + "%",
    tip: `Context: ${percent}% used · ${full(used)} of ${full(window)} tokens`,
    level: percent >= 90 ? "full" : percent >= 80 ? "high" : undefined,
  };
}
