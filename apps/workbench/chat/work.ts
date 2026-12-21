import type { Message } from "../../../packages/protocol";
import type { ToolStep } from "../../../packages/agents";

import { isPreparation } from "../../../packages/protocol/transcript";
export { completedText, isPreparation } from "../../../packages/protocol/transcript";

// wc-threads applies interruption state only to the group after the last user prompt.
export function canFoldWork(message: Message, latestEnd?: Message) {
  if (!Number.isFinite(message.finishedAt) || !message.text.trim()) return false;
  if (!latestEnd) return true;
  if (latestEnd.role === "error" && (!message.turnId || message.turnId === latestEnd.turnId))
    return false;
  return !message.steps?.some((step) => step.status === "running" || step.status === "interrupted");
}

export function stepDetails(step: ToolStep) {
  if (
    isPreparation(step) &&
    step.status === "completed" &&
    !step.detail &&
    step.output === "Workspace preparation completed."
  )
    return "";
  return [step.detail, step.output].filter(Boolean).join("\n");
}

// Match wc-threads' completed-turn precision, including the transition to whole seconds.
export function workDuration({ createdAt, finishedAt }: Message) {
  if (typeof createdAt !== "number" || typeof finishedAt !== "number") return;
  const ms = finishedAt - createdAt;
  if (!Number.isFinite(ms) || ms < 0) return;
  if (ms < 1000) return Math.max(1, ms) + "ms";
  if (ms < 9950) return (ms / 1000).toFixed(1) + "s";
  return formatSeconds(Math.round(ms / 1000));
}

export function liveDuration(started: number | undefined, now: number) {
  if (typeof started !== "number" || !Number.isFinite(now - started)) return;
  return formatSeconds(Math.max(0, Math.floor((now - started) / 1000)));
}

function formatSeconds(seconds: number) {
  if (!seconds) return "0s";
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part, i) => (part ? part + ["h", "m", "s"][i] : ""))
    .filter(Boolean)
    .join(" ");
}
