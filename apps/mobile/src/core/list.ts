import type { Thread } from "../../../../packages/protocol";
import { isBlank } from "../../../workbench/app/state";
import { isUserStop } from "../../../workbench/chat/work";
import type { Open } from "./phone";

export const needsYou = (busy: string | undefined) =>
  busy === "Needs approval" || busy === "Waiting for input";

/** What a row says besides its title. */
export function labelOf(thread: Thread, busy: string | undefined) {
  if (busy) return busy;
  const last = thread.messages.at(-1);
  if (last?.role === "error") return isUserStop(last) ? "Stopped" : "Failed";
  return thread.unread ? "Done" : "";
}
/** A thread with where it is from. `host` is the id of its computer. */
export type Row = {
  host: string;
  computer: string;
  project: string;
  busy?: string;
  thread: Thread;
};
/** The threads of every computer, without the ones no list shows. */
export const rowsOf = (open: Open[]): Row[] =>
  open.flatMap(({ session, view: { threads, projects, busy } }) => {
    const names = new Map(projects.map(({ id, name }) => [id, name]));
    const { id: host, label: computer } = session.computer;
    return threads.flatMap((thread) =>
      isBlank(thread) || thread.side
        ? []
        : [
            {
              host,
              computer,
              project: names.get(thread.project) ?? "No project",
              busy: busy[thread.id],
              thread,
            },
          ],
    );
  });
export const rowKey = ({ host, thread }: Row) => host + "/" + thread.id;

export type Group = { title: string; rows: Row[] };

/** The threads as the phone lists them: what waits for the user comes first. */
export function groupThreads(rows: Row[], now: number): Group[] {
  const groups: Record<string, Row[]> = {
    "Needs you": [],
    Working: [],
    Pinned: [],
    Recent: [],
    Snoozed: [],
    Settled: [],
  };
  for (const row of [...rows].sort((a, b) => b.thread.updated - a.thread.updated)) {
    const { thread, busy } = row;
    if (needsYou(busy)) groups["Needs you"].push(row);
    else if (busy) groups.Working.push(row);
    else if (thread.archivedAt) continue;
    else if (thread.settled || thread.movedTo) groups.Settled.push(row);
    else if ((thread.snoozedUntil ?? 0) > now) groups.Snoozed.push(row);
    else groups[thread.pinned ? "Pinned" : "Recent"].push(row);
  }
  return Object.entries(groups).flatMap(([title, rows]) => (rows.length ? { title, rows } : []));
}
