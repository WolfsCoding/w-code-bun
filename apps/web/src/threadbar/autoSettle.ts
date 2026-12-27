import type { State, Thread } from "@w-code/contracts";
import { samePull, type PullRef } from "@w-code/pulls/model";
import { placement } from "./model";

export type Status = Record<string, string>;
const unsent = (t: Thread) => !!t.queue?.length || !!t.draft.trim();

type Inactivity = { days: number; keepPulls: boolean };

/** Settles the threads that went quiet. Reopening or waking one keeps it open until it is used again. */
export function settleInactive(
  state: State,
  status: Status,
  rules: Inactivity | ((project: string) => Inactivity | undefined),
  now: number,
): State {
  let changed = false;
  const threads = state.threads.map((t) => {
    const rule = typeof rules === "function" ? rules(t.project) : rules;
    if (!rule || t.archivedAt || t.movedTo || t.side || t.neverAutoSettle || t.autoSettled === t.updated)
      return t;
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
      (rule.keepPulls && !!t.pullRequests?.length) ||
      now - t.updated < rule.days * 86_400_000
    )
      return t;
    changed = true;
    return { ...t, ...placement("Settled", now), autoSettled: t.updated };
  });
  return changed ? { ...state, threads } : state;
}

/** Threads whose last open pull request closed since the previous call. `open` carries the memory. */
export function finishedPulls(
  threads: Thread[],
  status: Status,
  open: Map<string, PullRef[]>,
  settleMerged: (project: string) => boolean = () => true,
) {
  return threads.flatMap((t) => {
    const current = t.pullRequests?.filter((link) => link.state === "open");
    const previous = open.get(t.id);
    if (current?.length) open.set(t.id, current);
    else if (previous && !status[t.id] && !t.watching) {
      open.delete(t.id);
      if (t.archivedAt || t.movedTo || t.side || t.settled || t.neverAutoSettle || unsent(t)) return [];
      if (
        t.pullRequests?.some(
          (link) =>
            previous.some((ref) => samePull(ref, link)) &&
            (link.state === "closed" || (link.state === "merged" && settleMerged(t.project))),
        )
      )
        return [t.id];
    }
    return [];
  });
}
