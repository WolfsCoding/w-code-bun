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

/*
 * What a turn does to its thread, as useChatRuns in the workbench does it. Both save the thread, so
 * both have to arrive at the same messages.
 */
type Terminal = Extract<WireEvent, { type: "error" | "end" }>;

const replyOf = (thread: Thread, turn: string, update: (message: Message) => Message): Thread => ({
  ...thread,
  messages: thread.messages.map((message) =>
    message.turnId === turn && message.role === "assistant" ? update(message) : message,
  ),
});

/** The thread with the user's message and an empty reply. */
export function beginTurn(
  thread: Thread,
  { id, text }: Pick<FollowUp, "id" | "text">,
  now: number,
): Thread {
  const both = { turnId: id, createdAt: now };
  return {
    ...thread,
    title: thread.title === "New thread" ? titleSeed(text) : thread.title,
    updated: now,
    snoozedUntil: undefined,
    queue: thread.queue?.filter((item) => item.id !== id),
    // A rewind point belongs to the session it was recorded in.
    resumeSessionAt: thread.sessionId ? thread.resumeSessionAt : undefined,
    messages: [
      ...thread.messages.filter((message) => message.turnId !== id),
      { role: "user", text, ...both },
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
    case "tool":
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
      return event.value === "done" ? undefined : event.value === "reasoning" ? "Thinking" : "Working…";
    case "text":
      return event.value ? "Streaming…" : undefined;
    case "tool":
    case "resolved":
      return "Working…";
    case "approval":
      return "Needs approval";
    case "input":
      return "Waiting for input";
  }
}

export function finishTurn(thread: Thread, turn: string, end: Terminal, seen: ProviderStatus[]): Thread {
  const finishedAt = end.finishedAt ?? Date.now();
  const failure = end.type === "error" ? end.value || "Agent stopped" : "";
  return {
    ...thread,
    updated: finishedAt,
    ...(end.messageRecorded ? { resumeSessionAt: undefined } : {}),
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
        },
      ];
    }),
  };
}
