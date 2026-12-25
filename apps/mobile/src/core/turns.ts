import type {
  FollowUp,
  Message,
  ProviderStatus,
  Thread,
  WireEvent,
} from "../../../../packages/protocol";
import {
  appendReplyText,
  appendSteer,
  completedText,
  titleSeed,
} from "../../../../packages/protocol/transcript";
import { attachedFolders } from "../../../workbench/chat/attachments";
import { afterLimit, type LimitRules } from "../../../workbench/chat/limitStop";
import { kept } from "./files";

/*
 * What a turn does to its thread, as useChatRuns in the workbench does it. Both save the thread, so
 * both have to arrive at the same messages.
 */
type Terminal = Extract<WireEvent, { type: "error" | "end" }>;
/** What a turn told that only its end puts into the thread. */
export type Seen = { statuses: ProviderStatus[]; limit?: Message["limit"] };

const replyOf = (thread: Thread, turn: string, update: (message: Message) => Message): Thread => ({
  ...thread,
  messages: thread.messages.map((message) =>
    message.turnId === turn && message.role === "assistant" ? update(message) : message,
  ),
});

/** The folders a turn may read: those attached so far, and the ones of this message. */
export function foldersOf(thread: Pick<Thread, "folders">, message: FollowUp) {
  const all = [...new Set([...(thread.folders ?? []), ...attachedFolders(message)])];
  return all.length ? all : undefined;
}
/** The thread with the user's message and an empty reply. */
export function beginTurn(thread: Thread, message: FollowUp, now: number): Thread {
  const { id, text, attachments } = message;
  const both = { turnId: id, createdAt: now };
  const sessionId = thread.fresh ? undefined : thread.sessionId;
  const { provider, account, model } = thread;
  const ran = { provider, account, model };
  return {
    ...thread,
    fresh: undefined,
    folders: foldersOf(thread, message),
    sessionId,
    resumeAtReset: undefined,
    title: thread.title === "New thread" ? titleSeed(text) : thread.title,
    updated: now,
    snoozedUntil: undefined,
    queue: thread.queue?.filter((item) => item.id !== id),
    // A rewind point belongs to the session it was recorded in.
    resumeSessionAt: sessionId ? thread.resumeSessionAt : undefined,
    messages: [
      ...thread.messages.filter((message) => message.turnId !== id),
      {
        role: "user",
        text,
        ran,
        ...kept(attachments),
        ...(thread.fresh ? { fresh: true } : {}),
        ...both,
      },
      { role: "assistant", text: "", ...both },
    ],
  };
}
/** The turn's reply, emptied. Following a turn tells everything from its beginning. */
export const restartTurn = (thread: Thread, turn: string, started?: number): Thread =>
  replyOf(thread, turn, ({ role, turnId, createdAt }) => ({
    role,
    text: "",
    turnId,
    createdAt: started ?? createdAt,
  }));

export function applyEvent(thread: Thread, turn: string, event: WireEvent): Thread {
  switch (event.type) {
    case "session":
      return { ...thread, sessionId: event.value };
    case "text":
      return replyOf(thread, turn, (message) => ({ ...message, ...appendReplyText(message, event) }));
    case "steer":
      return replyOf(thread, turn, (message) => ({ ...message, ...appendSteer(message, event.value) }));
    case "usage":
      return replyOf(thread, turn, (message) => ({ ...message, usage: event.value }));
    case "goal":
      return replyOf(thread, turn, (message) => ({ ...message, goal: event.value }));
    case "tasks":
      return replyOf(thread, turn, (message) => ({ ...message, tasks: event.value }));
    case "context":
      return replyOf(thread, turn, (message) => ({
        ...message,
        context: { ...message.context, ...event.value },
      }));
    case "tool":
      // A subagent's steps stay in the journal and out of the thread's own work.
      if (event.value.agent) return thread;
      return replyOf(thread, turn, (message) => {
        const steps = message.steps ?? [];
        const known = steps.some((step) => step.id === event.value.id);
        return {
          ...message,
          steps: known
            ? steps.map((step) => (step.id === event.value.id ? event.value : step))
            : [...steps, event.value],
        };
      });
    default:
      return thread;
  }
}

/** What the thread does right now, in a word. Undefined when the event does not tell. */
export function activityOf(event: WireEvent) {
  switch (event.type) {
    case "status":
      if (event.value === "done") return;
      if (event.value === "compacting" || event.value === "contextCompaction")
        return "Compacting context…";
      return event.value === "reasoning" ? "Thinking" : "Working…";
    case "text":
      return event.value ? "Streaming…" : undefined;
    case "tool":
      return event.value.agent ? undefined : "Working…";
    case "resolved":
      return "Working…";
    case "approval":
      return "Needs approval";
    case "input":
      return "Waiting for input";
  }
}

/** `limit` is the usage limit that stopped the turn, and `rules` what it does to the thread. */
export function finishTurn(
  thread: Thread,
  turn: string,
  end: Terminal,
  { statuses: seen, limit, rules }: Seen & { rules: LimitRules },
): Thread {
  const finishedAt = end.finishedAt ?? Date.now();
  const failure = end.type === "error" ? end.value || "Agent stopped" : "";
  return {
    ...thread,
    updated: finishedAt,
    ...(end.messageRecorded ? { resumeSessionAt: undefined } : {}),
    ...(failure && limit ? afterLimit(limit, rules, finishedAt) : {}),
    messages: thread.messages.flatMap<Message>((message) => {
      if (message.turnId !== turn || message.role !== "assistant") return [message];
      const steps = message.steps?.map((step) =>
        step.status === "running" ? { ...step, status: "interrupted" as const } : step,
      );
      const done: Message = {
        ...message,
        ...(steps ? { steps } : {}),
        createdAt: end.startedAt ?? message.createdAt,
        finishedAt,
      };
      const statuses =
        !failure && !steps?.length ? seen : seen.filter((status) => status === "reasoning");
      if (statuses.length) done.providerStatuses = statuses;
      if (!failure) return [{ ...done, text: completedText(done) }];
      return [
        ...(message.text || steps?.length || message.workMessages?.length ? [done] : []),
        {
          role: "error",
          text: failure,
          turnId: turn,
          createdAt: finishedAt,
          stoppedByUser: !!end.stoppedByUser,
          ...(limit ? { limit } : {}),
        },
      ];
    }),
  };
}
