import { accountId } from "@w-code/agents/accounts";
import type { Thread, TurnSummary, WireEvent } from "@w-code/contracts";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";

/** A turn that ended because the app closed or crashed. */
export type CutTurn = Pick<TurnSummary, "id" | "provider" | "account" | "access" | "userText"> & {
  thread: string;
  session: string | null;
  events: WireEvent[];
  /** Every turn of its thread, the newest first. */
  turns: Pick<TurnSummary, "id" | "userText" | "started">[];
};

// A turn that keeps crashing the app would otherwise start again forever.
const CHAIN = 3;
const CHAIN_WINDOW = 5 * 60000;

/** Whether the thread can go on by itself, following T3 Code's rules for its restarts. */
export function canContinue(cut: CutTurn, thread: Thread, now: number) {
  const { events, turns } = cut;
  if (thread.settled || thread.archivedAt || (thread.snoozedUntil ?? 0) > now) return false;
  if (thread.fresh) return false;
  if (turns[0]?.id !== cut.id || cut.access === "read-only") return false;
  // Without its session, or before the agent had the message, there is nothing to go on with.
  if (!cut.session || thread.sessionId !== cut.session || accountId(thread) !== accountId(cut))
    return false;
  if (!events.some((event) => event.type === "status" && event.value === "running")) return false;
  if (/^\s*\/compact(\s|$)/.test(cut.userText)) return false;
  // It waited for the user, whose answer the agent can no longer take.
  const waiting = new Set<string>();
  for (const event of events) {
    if (event.type === "approval" || event.type === "input") waiting.add(event.value.id);
    if (event.type === "resolved") waiting.delete(event.value);
  }
  if (waiting.size) return false;
  const last = turns.slice(0, CHAIN);
  return (
    last.length < CHAIN ||
    last.some((turn) => turn.userText !== CONTINUE_PROMPT || turn.started < now - CHAIN_WINDOW)
  );
}
