import type { Thread } from "../../../packages/protocol";

type Limited = Pick<
  Thread,
  "messages" | "sessionId" | "fresh" | "settled" | "archivedAt" | "snoozedUntil" | "resumeAtReset"
>;
// The provider's clock and this one can differ, and a request just before the reset fails again.
const GRACE = 10_000;

/** The usage limit that ended the thread's last turn, while its session can still go on. */
export function limitStop({ messages, sessionId, fresh }: Limited) {
  const last = messages.at(-1);
  if (last?.role !== "error" || !last.limit || !sessionId || fresh) return;
  const { window, resetsAt } = last.limit;
  // A reset from before the stop says nothing about when the limit ends.
  return { window, resetsAt: resetsAt && resetsAt > (last.createdAt ?? 0) ? resetsAt : undefined };
}

/** When the thread goes on by itself. A snooze that ends later than the limit wins. */
export function resumeTime(thread: Limited) {
  if (!thread.resumeAtReset || thread.settled || thread.archivedAt) return;
  const resetsAt = limitStop(thread)?.resetsAt;
  return resetsAt && Math.max(resetsAt + GRACE, thread.snoozedUntil ?? 0);
}
