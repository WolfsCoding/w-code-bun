import type { Thread } from ".";

type Placement = Pick<Thread, "pinned" | "settled"> &
  Record<"settledAt" | "archivedAt" | "snoozedUntil" | "order", number | undefined>;

/** Reopening an old thread keeps it active until its next update. */
export function unarchive(thread: Thread) {
  return { ...placement("Active", Date.now()), autoSettled: thread.updated };
}

/** The fields that put a thread in a section of the sidebar. */
export function placement(
  section: "Active" | "Pinned" | "Settled" | "Archived",
  now: number,
): Placement {
  const settled = section === "Settled" || section === "Archived";
  return {
    pinned: section === "Pinned",
    settled,
    settledAt: settled ? now : undefined,
    archivedAt: section === "Archived" ? now : undefined,
    snoozedUntil: undefined,
    order: undefined,
  };
}
