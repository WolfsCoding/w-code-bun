import type { AgentEvent, Message, Thread } from "./index";
import type { ToolStep } from "../agents";

// Match wc-threads launch.ts for both new requests and journal replay.
export function titleSeed(value: string) {
  const firstLine = value.trim().split(/\r?\n/, 1)[0];
  return Array.from(firstLine).slice(0, 100).join("").trim() || "New thread";
}

/** A prompt for a thread. Without a provider session, the conversation so far goes along. */
export function promptFor(thread: Pick<Thread, "sessionId" | "messages">, prompt: string) {
  if (thread.sessionId || !thread.messages.length) return prompt;
  const prior = thread.messages
    .filter((m) => m.role !== "error")
    .map((m) => m.role + ": " + m.text)
    .join("\n")
    .slice(-24000);
  return "Earlier conversation for context:\n" + prior + "\n\nCurrent request:\n" + prompt;
}

export function isPreparation(step: ToolStep) {
  return step.id.startsWith("workspace-preparation:");
}

export type ReplyText = Pick<Message, "text" | "answerStepIndex" | "workMessages" | "answerWorkIndex">;

// wc-threads uses the last non-commentary message as the answer. Preserve the
// original position of earlier messages even if tool updates arrive out of order.
export function appendReplyText(
  message: ReplyText & Pick<Message, "steps">,
  event: Extract<AgentEvent, { type: "text" }>,
  stepCount = message.steps?.length ?? 0,
): ReplyText {
  let { text, answerStepIndex, workMessages, answerWorkIndex } = message;
  if (!event.value) return { text, answerStepIndex, workMessages, answerWorkIndex };
  // Both CLI adapters separate messages with two newlines for older consumers.
  // Remove only that separator, never whitespace from a streamed delta.
  const value =
    event.startsMessage && (text || workMessages?.length) && event.value.startsWith("\n\n")
      ? event.value.slice(2)
      : event.value;
  if (event.commentary) {
    const items = workMessages?.slice() ?? [];
    const last = items.at(-1);
    const continuing = answerStepIndex === undefined || answerWorkIndex !== undefined;
    if (!event.startsMessage && last?.commentary && continuing) {
      items[items.length - 1] = { ...last, text: last.text + value };
    } else {
      if (answerStepIndex !== undefined) answerWorkIndex ??= items.length;
      items.push({ stepIndex: stepCount, text: value, commentary: true });
    }
    workMessages = items;
  } else if (event.startsMessage || answerStepIndex === undefined) {
    if (text && answerStepIndex !== undefined) {
      const items = workMessages?.slice() ?? [];
      items.splice(answerWorkIndex ?? items.length, 0, { stepIndex: answerStepIndex, text });
      workMessages = items;
    }
    answerWorkIndex = undefined;
    answerStepIndex = stepCount;
    text = value;
  } else {
    text += value;
  }
  return { text, answerStepIndex, workMessages, answerWorkIndex };
}

// A reply that was still arriving stays whole, ahead of the steer sent while it streamed.
export function appendSteer(
  message: ReplyText & Pick<Message, "steps">,
  text: string,
  stepCount = message.steps?.length ?? 0,
): ReplyText {
  const { answerStepIndex } = message;
  const workMessages = message.workMessages?.slice() ?? [];
  const answerWorkIndex =
    answerStepIndex === undefined ? undefined : (message.answerWorkIndex ?? workMessages.length);
  workMessages.push({ stepIndex: stepCount, text, steer: true });
  return { text: message.text, answerStepIndex, workMessages, answerWorkIndex };
}

export function completedText({ text, steps, workMessages }: Message) {
  return (
    text ||
    (workMessages?.length || steps?.some((step) => !isPreparation(step)) ? "" : "(empty response)")
  );
}
