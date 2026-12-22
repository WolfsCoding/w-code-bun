import type { Preferences } from "../../../packages/preferences";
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

type Shortcut = Preferences["sendShortcut"];
/**
 * What Enter asks of the composer: send, send the other way for one message, or nothing,
 * which leaves a new line. The other way takes Ctrl where Enter sends, and Shift on top
 * where Ctrl+Enter sends.
 */
export function enterIntent(shortcut: Shortcut, text: string, modifier: boolean, shift: boolean) {
  if (shortcut === "enter") return shift ? undefined : modifier ? "other" : "send";
  if (modifier) return shift ? "other" : "send";
  if (!shift && shortcut === "mod-enter-multiline" && !text.includes("\n")) return "send";
}
export const otherShortcut = (shortcut: Shortcut) =>
  shortcut === "enter" ? "Control+Enter" : "Control+Shift+Enter";

/** What a message sent while a turn runs does. A turn that takes no message queues it. */
export function followUpAction(
  preferred: Preferences["followUpBehavior"],
  other: boolean,
  block: string | undefined,
) {
  if (block) return "queue";
  return other ? (preferred === "steer" ? "queue" : "steer") : preferred;
}

/**
 * The send button's name and its tooltip, which the key for the other action follows.
 * `action` is absent while no turn runs. `waiting` is a queue the message would join.
 */
export function sendLabel(
  action: "steer" | "queue" | undefined,
  block: string | undefined,
  waiting: boolean,
) {
  if (!action) return { name: waiting ? "Queue message" : "Send message" };
  if (action === "steer") return { name: "Steer message", tip: "Steer message · queue it instead with" };
  return { name: "Queue message", tip: "Queue message · " + (block ?? "steer it instead with") };
}
