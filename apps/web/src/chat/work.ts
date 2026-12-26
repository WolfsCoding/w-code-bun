import type { Message } from "@w-code/contracts";
import type { ToolStep } from "@w-code/agents";
import type { WorkItem } from "./toolGroups";

import { sentMessage } from "@w-code/contracts/sent";
import { isPreparation } from "@w-code/contracts/transcript";
export { completedText, isPreparation } from "@w-code/contracts/transcript";

// Only unwrap a single quoted shell payload. Keep the original in the expandable details.
export function commandText(detail: string) {
  const command = detail.trim();
  const wrapped = command.match(
    /^(?:[^\s"']*[\\/])?(?:bash|zsh|sh|pwsh|powershell|cmd)(?:\.exe)?\s+(?:-NoProfile\s+)?(?:-lc|-c|-Command|\/c)\s+(?:"([^"]+)"|'([^']+)')$/i,
  );
  const display = wrapped?.[1] ?? wrapped?.[2] ?? command;
  return display.replace(/[\x00-\x08\x0b\x0c\x0e-\x1f\x7f]/g, (c) =>
    c === "\x7f" ? "␡" : String.fromCharCode(0x2400 + c.charCodeAt(0)),
  );
}

export function liveCommand(command: string, running: boolean) {
  const first = command.match(/^(?:"([^"]+)"|'([^']+)'|([^\s;&|<>]+))(?=$|[\s;&|<>])/);
  const program = (first?.[1] ?? first?.[2] ?? first?.[3])?.split(/[\\/]/).at(-1);
  const verb = running ? "Running " : "Ran ";
  if (!program || !/^[\w][\w.+-]*$/.test(program) || /^(cd|env|export|set|sudo|exec)$/i.test(program))
    return verb + "command";
  return verb + program;
}

export function commandFailure(exitCode?: number) {
  return Number.isSafeInteger(exitCode) && exitCode ? "Exit " + exitCode : "Failed";
}

/** The status of a turn that stays open only for a command in the background. */
export const waitingForCommand = "Waiting for a command";

// A settled tool can stay live only while it is the last entry in the turn.
// Later messages don't affect operations that are actually still running. Thinking
// between two tools stays in their line, so nothing moves.
export function liveActivity(items: WorkItem[] | undefined, busy?: string, trailingAnswer = false) {
  const liveIds = new Set<string>();
  if (!busy || ["Needs approval", "Waiting for input", waitingForCommand].includes(busy))
    return { liveIds, thinking: false };
  for (const item of items ?? []) {
    if ("status" in item && item.status === "running") liveIds.add(item.id);
  }
  const last = trailingAnswer ? undefined : items?.at(-1);
  if (
    !liveIds.size &&
    busy !== "Streaming…" &&
    last &&
    "status" in last &&
    !isPreparation(last) &&
    !last.asked &&
    !sentMessage(last)
  ) {
    // A failed last operation keeps the expandable Thinking heading, even alone.
    if (last.status === "completed" || last.status === "failed") liveIds.add(last.id);
  }
  return { liveIds, thinking: !liveIds.size && busy !== "Streaming…" };
}

// wc-threads applies interruption state only to the group after the last user prompt.
export function canFoldWork(message: Message, latestEnd?: Message) {
  if (!message.text.trim()) return false;
  // Legacy answers with completed tools can fold under "Worked" without a duration.
  if (!Number.isFinite(message.finishedAt) && !message.steps?.every((s) => s.status === "completed"))
    return false;
  // A successful turn can finish without a provider sending each tool's final event.
  return latestEnd?.role !== "error" || (!!message.turnId && message.turnId !== latestEnd.turnId);
}

export function isUserStop(message: Message) {
  // Older snapshots only recorded the terminal text.
  return message.stoppedByUser ?? message.text === "Stopped";
}

// Keep original indices for fork and restore. Only move a terminal row when its
// own answer moves outside the work group, after the next user send.
export function transcriptRows(messages: Message[], start: number) {
  const lastPrompt = messages.findLastIndex((m) => m.role === "user");
  const rows = [];
  for (let index = start; index < messages.length; index++) {
    const m = messages[index];
    const latest = index > lastPrompt;
    const fold = m.role === "assistant" && canFoldWork(m, latest ? messages.at(-1) : undefined);
    const next = messages[index + 1];
    const terminal =
      !latest && fold && next?.role === "error" && next.turnId === m.turnId ? next : undefined;
    rows.push({ m, index, fold, terminal });
    if (terminal) index++;
  }
  return rows;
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
