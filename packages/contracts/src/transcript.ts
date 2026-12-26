import type { AgentEvent, Attachment, Message } from ".";
import type { ToolStep } from "@w-code/agents";
import { plainMentions } from "./mentions";

// Match wc-threads launch.ts for both new requests and journal replay.
export function titleSeed(value: string) {
  const firstLine = plainMentions(value).trim().split(/\r?\n/, 1)[0];
  return Array.from(firstLine).slice(0, 100).join("").trim() || "New thread";
}

/**
 * What W Code sends by itself to go on with a turn that a restart or a usage limit cut short.
 * The timeline shows a line in place of this message. The wording is T3 Code's.
 */
export const CONTINUE_PROMPT =
  "Continue where you left off. Your last turn was cut short, so a command or other action it started may have finished or may still be running. Before you repeat one that changes state, confirm it did not take effect and is not still running; if you cannot tell, say so instead of repeating it.";

/** Stands for the text of a message that holds only attachments. */
export const attachedNames = (attachments: Attachment[] = []) =>
  attachments.map(({ name }) => name).join(", ");

export function isPreparation(step: ToolStep) {
  return step.id.startsWith("workspace-preparation:");
}

export const stepCountOf = ({ steps, stepCount = 0 }: Pick<Message, "steps" | "stepCount">) =>
  steps?.length ?? stepCount;

/** The turns whose tool calls the host keeps apart from these messages. */
export const turnsApart = (messages: Message[]) =>
  messages.flatMap(({ turnId, steps, stepCount }) => (turnId && stepCount && !steps ? [turnId] : []));

/** The message with its tool calls, where `read` knows the ones that are kept apart. */
export function withSteps(message: Message, read: (turn: string) => ToolStep[] | undefined): Message {
  const { stepCount, sent, ...rest } = message;
  const steps = stepCount && !message.steps && message.turnId ? read(message.turnId) : undefined;
  return steps ? { ...rest, steps } : message;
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
  attachments?: Attachment[],
): ReplyText {
  const { answerStepIndex } = message;
  const workMessages = message.workMessages?.slice() ?? [];
  const answerWorkIndex =
    answerStepIndex === undefined ? undefined : (message.answerWorkIndex ?? workMessages.length);
  workMessages.push({ stepIndex: stepCount, text, steer: true, ...(attachments && { attachments }) });
  return { text: message.text, answerStepIndex, workMessages, answerWorkIndex };
}

export function completedText({ text, steps, workMessages }: Message) {
  return (
    text ||
    (workMessages?.length || steps?.some((step) => !isPreparation(step)) ? "" : "(empty response)")
  );
}
