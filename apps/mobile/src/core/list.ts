import type { Thread } from "../../../../packages/protocol";
import { isBlank } from "../../../workbench/app/state";
import { isUserStop } from "../../../workbench/chat/work";
import type { View } from "./session";

export const needsYou = (busy: string | undefined) =>
  busy === "Needs approval" || busy === "Waiting for input";

/** What a row says besides its title. */
export function labelOf(thread: Thread, busy: string | undefined) {
  if (busy) return busy;
  const last = thread.messages.at(-1);
  if (last?.role === "error") return isUserStop(last) ? "Stopped" : "Failed";
  return thread.unread ? "Done" : "";
}
export type Group = { title: string; threads: Thread[] };

/** The threads as the phone lists them: what waits for the user comes first. */
export function groupThreads({ threads, busy }: Pick<View, "threads" | "busy">, now: number): Group[] {
  const groups: Record<string, Thread[]> = {
    "Needs you": [],
    Working: [],
    Pinned: [],
    Recent: [],
    Snoozed: [],
    Settled: [],
  };
  for (const thread of [...threads].sort((a, b) => b.updated - a.updated)) {
    if (isBlank(thread) || thread.side) continue;
    const doing = busy[thread.id];
    if (needsYou(doing)) groups["Needs you"].push(thread);
    else if (doing) groups.Working.push(thread);
    else if (thread.archivedAt) continue;
    else if (thread.settled || thread.movedTo) groups.Settled.push(thread);
    else if ((thread.snoozedUntil ?? 0) > now) groups.Snoozed.push(thread);
    else groups[thread.pinned ? "Pinned" : "Recent"].push(thread);
  }
  return Object.entries(groups).flatMap(([title, threads]) =>
    threads.length ? { title, threads } : [],
  );
}
