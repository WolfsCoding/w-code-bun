import type { Message } from "./index";
import type { ToolStep } from "../agents";

// Match wc-threads launch.ts for both new requests and journal replay.
export function titleSeed(value: string) {
  const firstLine = value.trim().split(/\r?\n/, 1)[0];
  return Array.from(firstLine).slice(0, 100).join("").trim() || "New thread";
}

export function isPreparation(step: ToolStep) {
  return step.id.startsWith("workspace-preparation:");
}

export function completedText({ text, steps }: Message) {
  return text || (steps?.some((step) => !isPreparation(step)) ? "" : "(empty response)");
}
