// Placement follows T3 Code's client-runtime state/threadGroups.ts. See licenses/t3code.txt.
import type { Thread, ThreadGroup } from "../../../packages/protocol";
import { isListed } from "../app/state";
import type { Row, Section } from "./model";

/** Neighboring rows of a section: the members of one group, or rows without one. */
export type Block = { group?: ThreadGroup; rows: Row[] };

/** The longest name a group can have. */
export const nameLimit = 80;

export const createGroup = (name: string): ThreadGroup => ({
  id: crypto.randomUUID(),
  name: name.trim().slice(0, nameLimit),
});

/** A pinned member keeps its whole group in Pinned. */
export function joinPinned(pinned: Row[], active: Row[]) {
  const groups = new Set(pinned.flatMap(({ thread }) => thread.group?.id ?? []));
  const follows = (row: Row) => !!row.thread.group && groups.has(row.thread.group.id);
  return {
    pinned: [
      ...pinned,
      ...active.filter(follows).map((row) => ({ ...row, section: "Pinned" as const })),
    ],
    active: active.filter((row) => !follows(row)),
  };
}

const created = ({ thread }: Row) => thread.createdAt ?? thread.updated;
const place = (rows: Row[]) => {
  const orders = rows.flatMap(({ thread }) => thread.order ?? []);
  return orders.length ? Math.min(...orders) : -Infinity;
};

/**
 * A section's sorted rows with the members of each group together. In Pinned and Active the
 * members list in the order they were started or dragged into, so nothing moves while they run,
 * and Active lists its groups first.
 */
export function blocks(section: Section, rows: Row[]): Block[] {
  const groups = Map.groupBy(rows, ({ thread }) => thread.group?.id);
  const steady = section === "Pinned" || section === "Active";
  const blockOf = (members: Row[]): Block => ({
    group: members[0].thread.group,
    rows: steady
      ? [...members].sort(
          (a, b) =>
            (a.thread.order ?? Infinity) - (b.thread.order ?? Infinity) || created(a) - created(b),
        )
      : members,
  });
  if (section === "Active") {
    const loose = groups.get(undefined);
    groups.delete(undefined);
    return [
      ...[...groups.values()]
        .map(blockOf)
        .sort((a, b) => place(a.rows) - place(b.rows) || created(b.rows[0]) - created(a.rows[0])),
      ...(loose ? [{ rows: loose }] : []),
    ];
  }
  const result: Block[] = [];
  for (const row of rows) {
    const { group } = row.thread;
    const members = groups.get(group?.id)!;
    const last = result.at(-1);
    if (group) {
      if (members[0] === row) result.push(blockOf(members));
    } else if (last && !last.group) last.rows.push(row);
    else result.push({ rows: [row] });
  }
  return result;
}

/** The groups that `ids` can join, by name. One whose threads are all settled is not offered. */
export function joinable(threads: Thread[], ids: string[]) {
  const groups = new Map<string, ThreadGroup>();
  for (const thread of threads)
    if (thread.group && isListed(thread) && !thread.settled && !thread.archivedAt)
      groups.set(thread.group.id, thread.group);
  const moving = threads.filter((thread) => ids.includes(thread.id));
  return [...groups.values()]
    .filter(({ id }) => moving.some((thread) => thread.group?.id !== id))
    .sort((a, b) => a.name.localeCompare(b.name));
}

const urgency = [
  "Input",
  "Approval",
  "Failed",
  "Limited",
  "Setting up",
  "Working",
  "Waiting",
  "Done",
  "Woke",
];

/** The label a collapsed group shows for its rows: the one that needs the user the most. */
export const groupLabel = (rows: Row[]): Row["label"] =>
  rows
    .map((row) => row.label)
    .filter(Boolean)
    .sort((a, b) => urgency.indexOf(a) - urgency.indexOf(b))[0] ?? "";
