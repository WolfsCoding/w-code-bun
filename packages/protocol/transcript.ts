import type { Message } from "./index";
import type { ToolStep } from "../agents";

// Adapted from T3 Code packages/client-runtime/src/operations/threadTitle.ts.
export function titleSeed(value: string) {
  const text = value.trim().replace(/\s+/gu, " ").normalize("NFC");
  const chars = Array.from(
    new Intl.Segmenter(undefined, { granularity: "grapheme" }).segment(text),
    (part) => part.segment,
  );
  return chars.length > 50 ? chars.slice(0, 50).join("").trimEnd() + "…" : text || "New thread";
}

export function isPreparation(step: ToolStep) {
  return step.id.startsWith("workspace-preparation:");
}

export function completedText({ text, steps }: Message) {
  return text || (steps?.some((step) => !isPreparation(step)) ? "" : "(empty response)");
}
