import type { State, Thread } from "../../../packages/protocol";
import { placement } from "./model";

export type Status = Record<string, string>;
const hasOpenPull = (t: Thread) => !!t.pullRequests?.some((link) => link.state === "open");
const unsent = (t: Thread) => !!t.queue?.length || !!t.draft.trim();

/** Settles the threads that went quiet. Reopening or waking one keeps it open until it is used again. */
export function settleInactive(
  state: State,
  status: Status,
  { days, keepPulls }: { days: number; keepPulls: boolean },
  now: number,
): State {
  let changed = false;
  const threads = state.threads.map((t) => {
    if (t.side || t.neverAutoSettle || t.autoSettled === t.updated) return t;
    if (t.settled || t.snoozedUntil) {
      changed = true;
      return { ...t, autoSettled: t.updated };
    }
    if (
      t.id === state.current ||
      t.pinned ||
      status[t.id] ||
      !t.messages.length ||
      unsent(t) ||
      t.watching ||
      (keepPulls && hasOpenPull(t)) ||
      now - t.updated < days * 86_400_000
    )
      return t;
    changed = true;
    return { ...t, ...placement("Settled", now), autoSettled: t.updated };
  });
  return changed ? { ...state, threads } : state;
}

/** Threads whose last open pull request closed since the previous call. `open` carries the memory. */
export function finishedPulls(threads: Thread[], status: Status, open: Set<string>) {
  return threads.flatMap((t) => {
    if (hasOpenPull(t)) open.add(t.id);
    else if (open.has(t.id) && !status[t.id] && !t.watching) {
      open.delete(t.id);
      if (t.pullRequests?.length && !t.settled && !t.neverAutoSettle && !unsent(t)) return [t.id];
    }
    return [];
  });
}
