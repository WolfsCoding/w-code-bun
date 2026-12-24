// Follows recentThreadSwitcher.logic.ts and recentThreadVisits.logic.ts of T3 Code.
import { useState } from "react";
import type { Thread } from "../../../packages/protocol";
import { isListed } from "../app/state";

/** Every thread that can be opened: the visited ones, last visit first, then by last activity. */
export function recentThreads(threads: Thread[], visits: string[]) {
  const open = threads.filter((t) => isListed(t) && !t.archivedAt && !t.movedTo);
  const visited = visits.flatMap((id) => open.find((t) => t.id === id) ?? []);
  const others = open.filter((t) => !visits.includes(t.id)).sort((a, b) => b.updated - a.updated);
  return { threads: [...visited, ...others], visited: visited.length };
}

export function useRecentThreads(threads: Thread[], current: string | null) {
  const [visits, setVisits] = useState<string[]>([]);
  if (current !== null && visits[0] !== current)
    setVisits([current, ...visits.filter((id) => id !== current)]);
  return () => recentThreads(threads, visits);
}

/** The list while Ctrl is held. It shows after a moment, so that a tap only switches. */
export type Switcher = {
  order: string[];
  at: number;
  shown: boolean;
  /** Whether the first thread is not the one on screen, so that it can be switched to. */
  covered: boolean;
};

const limit = 10;
export function openSwitcher(
  recent: ReturnType<typeof recentThreads>,
  covered: boolean,
  by: 1 | -1,
): Switcher | undefined {
  const { visited } = recent;
  const order = recent.threads.slice(0, Math.max(limit, visited)).map((t) => t.id);
  if (order.length < (covered ? 1 : 2)) return;
  // Going back starts at the thread whose last visit is the longest ago.
  const last = visited > 1 ? visited - 1 : order.length - 1;
  return { order, at: covered ? 0 : by === 1 ? 1 : last, shown: false, covered };
}

export function stepSwitcher(open: Switcher, by: 1 | -1): Switcher {
  const { length } = open.order;
  return { ...open, at: (open.at + by + length) % length, shown: true };
}

/** The thread a row opens. The one on screen opens nothing. */
export const chosen = (open: Switcher, at = open.at) =>
  at === 0 && !open.covered ? undefined : open.order[at];
