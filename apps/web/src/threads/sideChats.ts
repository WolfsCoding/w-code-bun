import { accountId } from "@w-code/agents/accounts";
import { providerInfo } from "@w-code/agents/providers";
import type { Attachment, Message, Thread } from "@w-code/contracts";
import type { Preferences } from "@w-code/preferences";
import { createThread, isBlank } from "../app/state";

export type SideTarget = Preferences["sideThreadOpenTarget"];

/** As in T3 Code, a modifier or middle click reverses the preference for this click only. */
export function sideTarget(preference: SideTarget, alternate = false, available = true): SideTarget {
  if (!available) return "main";
  return alternate ? (preference === "panel" ? "main" : "panel") : preference;
}

export function alternateClick(
  event: Pick<MouseEvent, "ctrlKey" | "metaKey" | "button">,
  mac = navigator.platform.startsWith("Mac"),
) {
  return event.button === 1 || (mac ? event.metaKey : event.ctrlKey);
}

// The wording of T3 Code's ContextHandoffService.
const note =
  "You are in a side chat beside the main thread. The main thread may still be running in the same worktree. Answer the user's questions; do not continue or redo the main thread's task.";

/** The question of `/side …` or `/btw …`. Undefined when the message is something else. */
export const sideQuestion = (draft: string) =>
  /^\s*\/(?:side|btw)(?:\s+([\s\S]*))?$/.exec(draft)?.slice(1).join("").trim();

export function createSideChat(parent: Thread): Thread {
  return {
    ...createThread(parent.provider, parent, parent),
    title: "New thread",
    messages: [],
    tabs: [],
    active: "",
    side: true,
  };
}

/** The side chats of a thread, the latest first. One that nothing was typed into is not listed. */
export const sideChatsOf = (threads: Thread[], parent: string) =>
  threads
    .filter((thread) => thread.side && thread.parent === parent && !isBlank(thread))
    .sort((a, b) => b.updated - a.updated);

/**
 * What a side chat's next request continues. Its first one copies the parent's session, which
 * the parent can go on using meanwhile. The provider has saved nothing to copy before the parent
 * finished a turn, and another provider or account cannot read it, so those get the text of the
 * messages.
 */
export function sideRun(side: Thread, parent: Thread | undefined) {
  const { sessionId, forkSession, resumeSessionAt, messages } = side;
  const own = { sessionId, forkSession, resumeSessionAt, messages };
  if (sessionId || !parent) return own;
  const saved = parent.messages.some((message) => message.role === "assistant" && message.finishedAt);
  const copies = providerInfo[side.provider].forks && accountId(parent) === accountId(side);
  if (!messages.length && saved && parent.sessionId && copies)
    return {
      ...own,
      sessionId: parent.sessionId,
      forkSession: true,
      resumeSessionAt: parent.resumeSessionAt,
    };
  return { ...own, messages: [...parent.messages, ...messages] };
}

/** Told once: a session the side chat already runs in knows it. */
export const sidePrompt = (prompt: string, run: Pick<Thread, "sessionId" | "forkSession">) =>
  run.sessionId && !run.forkSession ? prompt : note + "\n\n" + prompt;

const speaker = { user: "Question", assistant: "Answer" };
const answered = (message: Message): message is Message & { role: "user" | "assistant" } =>
  message.role !== "error" && !!message.text.trim();

/** The side chat as an attachment for the parent's next message. */
export function sideResult(side: Thread): Attachment | undefined {
  if (!side.messages.some((message) => message.role === "assistant" && message.text.trim())) return;
  return {
    name: "Side chat · " + side.title,
    text: side.messages
      .filter(answered)
      .map(({ role, text }) => speaker[role] + ":\n" + text)
      .join("\n\n"),
  };
}
