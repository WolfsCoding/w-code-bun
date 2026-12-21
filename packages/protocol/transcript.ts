import type { AgentEvent, Message } from "./index";
import type { ToolStep } from "../agents";

// Match wc-threads launch.ts for both new requests and journal replay.
export function titleSeed(value: string) {
  const firstLine = value.trim().split(/\r?\n/, 1)[0];
  return Array.from(firstLine).slice(0, 100).join("").trim() || "New thread";
}

export function isPreparation(step: ToolStep) {
  return step.id.startsWith("workspace-preparation:");
}

// Keep the first-seen step positions stable across deltas and later tool updates.
// Streams without message boundaries (including older journals) have one answer.
export function appendReplyText(
  message: Pick<Message, "text" | "answerStepIndex" | "steps">,
  event: Extract<AgentEvent, { type: "text" }>,
  stepCount = message.steps?.length ?? 0,
) {
  const startsAnswer =
    event.value && !event.commentary && (event.startsMessage || message.answerStepIndex === undefined);
  return {
    text: message.text + event.value,
    answerStepIndex: startsAnswer ? stepCount : message.answerStepIndex,
  };
}

export function completedText({ text, steps }: Message) {
  return text || (steps?.some((step) => !isPreparation(step)) ? "" : "(empty response)");
}
