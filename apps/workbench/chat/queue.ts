import type { FollowUp, Message, Thread } from "../../../packages/protocol";
import { isUserStop } from "./work";

type Queued = Pick<Thread, "queue" | "queueHeld">;

export function enqueue(thread: Queued, item: FollowUp, first = false): Partial<Thread> {
  const queue = thread.queue ?? [];
  return { queue: first ? [item, ...queue] : [...queue, item] };
}

/** An emptied queue is no longer paused. */
export function removeQueued(thread: Queued, id: string): Partial<Thread> {
  const queue = (thread.queue ?? []).filter((item) => item.id !== id);
  return { queue, queueHeld: queue.length > 0 && !!thread.queueHeld };
}

export function moveQueued(thread: Queued, id: string, by: -1 | 1): Partial<Thread> {
  const queue = (thread.queue ?? []).slice();
  const from = queue.findIndex((item) => item.id === id);
  const to = from + by;
  if (from < 0 || to < 0 || to >= queue.length) return {};
  queue.splice(to, 0, ...queue.splice(from, 1));
  return { queue };
}

export function editQueued(thread: Queued, id: string, text: string): Partial<Thread> {
  return { queue: (thread.queue ?? []).map((item) => (item.id === id ? { ...item, text } : item)) };
}

/**
 * Why a follow-up cannot join the turn this thread is running. Nothing when it can.
 * `codex exec` reads one prompt and nothing after it. Its app server can steer a turn, but
 * turns do not run on it.
 */
export function steerBlock(
  thread: Pick<Thread, "provider" | "messages">,
  followUp: Pick<FollowUp, "plan">,
) {
  if (thread.provider === "codex") return "Codex reads no messages while it works";
  // A turn keeps the mode it started in, and a plan only reads.
  const running = thread.messages.findLast((message) => message.role === "user");
  if (!running?.plan !== !followUp.plan)
    return followUp.plan ? "A plan needs a turn of its own" : "The running turn only plans";
}

/** The follow-up that starts when a turn of this thread has completed. */
export function nextQueued(thread: Queued) {
  return thread.queueHeld ? undefined : thread.queue?.[0];
}

/** Why a queue waits while no turn runs: only a completed turn starts the next one. */
export function queueNotice(messages: Message[]) {
  const last = messages.at(-1);
  if (last?.role !== "error") return "Waiting to be sent";
  return isUserStop(last) ? "Waiting: the last turn was stopped" : "Waiting: the last turn failed";
}
