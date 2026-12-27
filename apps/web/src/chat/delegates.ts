import type { ToolStep } from "@w-code/agents";
import type { Thread } from "@w-code/contracts";
import { isUserStop } from "./work";
import { sentHere } from "./rewind";

/** The threads that work on a task of `parent` and are not put away, oldest first. */
export const delegatesOf = (threads: Thread[], parent: string) =>
  threads
    .filter((t) => t.agent === "delegate" && t.parent === parent && !t.settled && !t.archivedAt)
    .sort((a, b) => (a.createdAt ?? 0) - (b.createdAt ?? 0));

/** The agents Claude Code or Codex started by itself in the latest turn. */
export function nativeSubagents({ messages }: Pick<Thread, "messages">) {
  const last = messages.findLast((message) => message.role === "assistant");
  const prompt = messages.findLastIndex((message) => message.role === "user");
  if (!last || messages.indexOf(last) < prompt) return [];
  return (last.steps ?? []).flatMap((step) =>
    step.subagent ? [{ ...step, subagent: step.subagent }] : [],
  );
}

/** The details panel also links to earlier turns, excluding history inherited from a fork. */
export function recordedSubagents(thread: Thread) {
  const agents = [];
  for (const message of thread.messages) {
    if (message.role !== "assistant" || !message.turnId || !sentHere(thread, message)) continue;
    for (const step of message.steps ?? []) {
      if (step.subagent) agents.push({ ...step, subagent: step.subagent, turn: message.turnId });
    }
  }
  return agents;
}

/** How the latest turn of a delegated thread is doing, and when it ran. */
export function delegateState({ messages }: Pick<Thread, "messages">, busy: boolean) {
  const last = messages.at(-1);
  const answer = messages.findLast((message) => message.role === "assistant");
  const state: ToolStep["status"] = busy
    ? "running"
    : last?.role === "error"
      ? isUserStop(last)
        ? "interrupted"
        : "failed"
      : "completed";
  const started =
    answer?.createdAt ?? messages.findLast((message) => message.role === "user")?.createdAt;
  return { state, started, finished: busy ? undefined : (answer?.finishedAt ?? started) };
}

export function subagentSummary(states: string[]) {
  const names = [
    ["waiting", "waiting for you"],
    ["running", "working"],
    ["completed", "done"],
    ["failed", "failed"],
    ["interrupted", "stopped"],
  ];
  return names
    .map(([state, name]) => [states.filter((item) => item === state).length, name] as const)
    .filter(([count]) => count)
    .map(([count, name]) => count + " " + name)
    .join(", ");
}
