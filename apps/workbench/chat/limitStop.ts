import type { LimitHit } from "../../../packages/agents/provider";
import type { Preferences } from "../../../packages/preferences";
import type { Message, Thread } from "../../../packages/protocol";

export type LimitRules = Pick<Preferences, "resumeAfterLimits" | "snoozeAfterLimits">;
type Limited = Pick<
  Thread,
  "messages" | "sessionId" | "fresh" | "settled" | "archivedAt" | "snoozedUntil" | "resumeAtReset"
>;
// The provider's clock and this one can differ, and a request just before the reset fails again.
const GRACE = 10_000;

/** A reset from before the stop says nothing about when the limit ends. */
export const limitReset = ({ limit, createdAt = 0 }: Message) =>
  limit?.resetsAt && limit.resetsAt > createdAt ? limit.resetsAt : undefined;

/** The usage limit that ended the thread's last turn, while its session can still go on. */
export function limitStop({ messages, sessionId, fresh }: Limited) {
  const last = messages.at(-1);
  if (last?.role !== "error" || !last.limit || !sessionId || fresh) return;
  return { window: last.limit.window, resetsAt: limitReset(last) };
}

/** What a usage limit that stops a turn at `now` does to its thread. */
export function afterLimit(
  { resetsAt = 0 }: LimitHit,
  { resumeAfterLimits, snoozeAfterLimits }: LimitRules,
  now: number,
): Pick<Partial<Thread>, "resumeAtReset" | "snoozedUntil"> {
  return {
    resumeAtReset: resumeAfterLimits,
    ...(snoozeAfterLimits && resetsAt > now ? { snoozedUntil: resetsAt } : {}),
  };
}

/** When the thread goes on by itself. A snooze that ends later than the limit wins. */
export function resumeTime(thread: Limited) {
  if (!thread.resumeAtReset || thread.settled || thread.archivedAt) return;
  const resetsAt = limitStop(thread)?.resetsAt;
  return resetsAt && Math.max(resetsAt + GRACE, thread.snoozedUntil ?? 0);
}
