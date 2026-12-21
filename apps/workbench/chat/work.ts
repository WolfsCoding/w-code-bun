import type { Message } from "../../../packages/protocol";

export type ProviderStatus = "running" | "done";
export type ChatMessage = Message & { providerStatuses?: ProviderStatus[] };

// Match wc-threads' completed-turn precision, including the transition to whole seconds.
export function workDuration({ createdAt, finishedAt }: Message) {
  if (typeof createdAt !== "number" || typeof finishedAt !== "number") return;
  const ms = finishedAt - createdAt;
  if (!Number.isFinite(ms) || ms < 0) return;
  if (ms < 1000) return Math.max(1, ms) + "ms";
  if (ms < 9950) return (ms / 1000).toFixed(1) + "s";
  const seconds = Math.round(ms / 1000);
  return [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60]
    .map((part, i) => (part ? part + ["h", "m", "s"][i] : ""))
    .filter(Boolean)
    .join(" ");
}
