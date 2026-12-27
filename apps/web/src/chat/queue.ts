import type { Preferences } from "@w-code/preferences";
import type { FollowUp, Message, Thread } from "@w-code/contracts";
import { attachedFolders, hasContent } from "./attachments";
import { isCommand } from "./commands";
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

/**
 * Puts a queued message into the message box and its draft aside. The queue waits meanwhile, or the
 * turn could end and send the message half-written.
 */
export function beginEdit(thread: Thread, id: string, running: boolean): Partial<Thread> {
  const item = thread.queue?.find((queued) => queued.id === id);
  if (!item || thread.editing) return {};
  const { draft, attachments, queueHeld } = thread;
  return {
    editing: { id, draft, attachments, held: !!queueHeld, running },
    draft: item.text,
    attachments: item.attachments ?? [],
    queueHeld: true,
  };
}

/** Brings the draft back. A message that left the queue meanwhile joins it again when saved. */
export function endEdit(thread: Thread, save: boolean): Partial<Thread> {
  const { editing, draft: text, attachments, queue = [] } = thread;
  if (!editing) return {};
  const item: FollowUp = { id: editing.id, text, attachments };
  const next = !save
    ? queue
    : queue.some(({ id }) => id === item.id)
      ? queue.map((queued) => (queued.id === item.id ? item : queued))
      : [item, ...queue];
  return {
    editing: undefined,
    draft: editing.draft,
    attachments: editing.attachments ?? [],
    queue: next,
    queueHeld: editing.held && next.length > 0,
  };
}

/** Whether the turn that would have sent the next message completed during the edit. */
export const sendsAfterEdit = ({ editing, messages }: Thread, running: boolean) =>
  !!editing?.running && !editing.held && !running && messages.at(-1)?.role !== "error";

/** Why a follow-up cannot join the turn this thread is running. Nothing when it can. */
export function steerBlock(
  thread: Pick<Thread, "provider" | "folders">,
  followUp: Pick<FollowUp, "text" | "attachments">,
) {
  if (isCommand(followUp.text)) return "A command needs a turn of its own";
  // Claude is told which folders it may read when a turn starts. Codex may read them all.
  if (thread.provider === "codex") return;
  if (attachedFolders(followUp).some((folder) => !thread.folders?.includes(folder)))
    return "A new folder needs a turn of its own";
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
function requiresModifier(shortcut: Shortcut, text: string) {
  return shortcut === "mod-enter" || (shortcut === "mod-enter-multiline" && /[\r\n]/.test(text));
}
export function enterIntent(shortcut: Shortcut, text: string, modifier: boolean, shift: boolean) {
  if (requiresModifier(shortcut, text)) return modifier ? (shift ? "other" : "send") : undefined;
  return shift ? undefined : modifier ? "other" : "send";
}
export const otherShortcut = (shortcut: Shortcut, text: string, mac = false) =>
  (mac ? "Meta" : "Control") + (requiresModifier(shortcut, text) ? "+Shift+Enter" : "+Enter");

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
 * `moves` is what the other key does while no turn runs and nothing waits.
 */
export function sendLabel(
  action: "steer" | "queue" | undefined,
  block: string | undefined,
  waiting: boolean,
  moves?: "next" | "background",
) {
  if (!action && waiting) return { name: "Queue message" };
  if (!action)
    return {
      name: "Send message",
      ...(moves === "next" && { tip: "Send message · open next thread with" }),
      ...(moves === "background" && { tip: "Send message · in the background with" }),
    };
  if (action === "steer") return { name: "Steer message", tip: "Steer message · queue it instead with" };
  return { name: "Queue message", tip: "Queue message · " + (block ?? "steer it instead with") };
}

/** Moves the unsent message into the queue, where it waits until something starts it. */
export function holdDraft(thread: Thread): Partial<Thread> {
  const { draft: text, attachments } = thread;
  if (!hasContent(text, attachments)) return {};
  return {
    ...enqueue(thread, { id: crypto.randomUUID(), text, attachments }),
    draft: "",
    attachments: [],
  };
}
