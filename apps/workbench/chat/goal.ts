import type { AgentGoal } from "../../../packages/agents";
import type { Thread } from "../../../packages/protocol";
import { sentHere } from "./rewind";

/** What Codex works towards in the thread's session, as its latest turns told. */
export function goalOf(thread: Thread): AgentGoal | undefined {
  if (thread.provider !== "codex" || !thread.sessionId || thread.fresh) return;
  const cleared = thread.messages.findLastIndex((message) => message.fresh);
  const told = thread.messages
    .slice(Math.max(0, cleared))
    .findLast((message) => message.goal !== undefined && sentHere(thread, message));
  return told?.goal ?? undefined;
}

export function goalTitle({ status }: AgentGoal, busy: boolean) {
  switch (status) {
    case "active":
      return busy ? "Pursuing goal" : "Goal set";
    case "paused":
      return "Goal paused";
    case "blocked":
      return "Goal blocked";
    case "usageLimited":
      return "Goal hit a usage limit";
    case "budgetLimited":
      return "Goal reached its token budget";
    case "complete":
      return "Goal complete";
  }
}
