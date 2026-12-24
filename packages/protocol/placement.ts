import type { Thread } from "./index";

type Placement = Pick<Thread, "pinned" | "settled"> &
  Record<"settledAt" | "archivedAt" | "snoozedUntil" | "order", number | undefined>;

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
