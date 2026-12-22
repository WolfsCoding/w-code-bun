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
