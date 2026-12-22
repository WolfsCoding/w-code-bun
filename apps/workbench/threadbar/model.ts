// Placement follows wc-threads/src/inbox.ts and navigation.ts. See licenses/code-oss.txt.
import type { State, Thread } from "../../../packages/protocol";
import { isUserStop } from "../chat/work";

export const sections = ["Pinned", "Active", "Working", "Snoozed", "Settled", "Archived"] as const;
export type Section = (typeof sections)[number];
export type Preferences = NonNullable<State["threadbar"]>;
// Device settings are inputs only. Never copy them into the per-project overrides.
export type SidebarPreferences = {
  hiddenNavigationEntries?: readonly string[];
  projectOrder?: "updated_at" | "created_at" | "manual";
  projectGrouping?: boolean;
  workingSection?: boolean;
  confirmUnpin?: boolean;
  confirmArchive?: boolean;
};
type RowPreferences = {
  folders?: boolean;
  sort?: SidebarPreferences["projectOrder"];
  workingSection?: boolean;
};
export type Edit = Partial<
  Pick<
    Thread,
    "pinned" | "settled" | "settledAt" | "snoozedUntil" | "archivedAt" | "unread" | "order" | "title"
  >
>;
export type Row = ReturnType<typeof describe>;

// Linked pull requests arrive from the optional forge integration.
export function linkedPull(thread: Thread & { pullRequests?: { number: number }[] }) {
  return thread.pullRequests?.[0];
}

// W compares the latest run's completion with the last visit, even on the open thread.
// Only reconcile at the transition to idle so a later visit or Mark as Read sticks.
export function finishRun(thread: Thread) {
  const last = thread.messages.at(-1);
  if (!last || last.role === "user" || (last.role === "assistant" && !last.finishedAt)) return thread;
  const unread = last.role !== "error" || !isUserStop(last);
  return thread.unread === unread ? thread : { ...thread, unread };
}

function activityLabel(thread: Thread, status: string) {
  if (/approval/i.test(status)) return "Approval";
  if (/waiting for input|awaiting input|needs input|user input/i.test(status)) return "Input";
  if (/plan ready/i.test(status)) return "Plan Ready";
  if (/starting|preparing|queued|connecting/i.test(status)) return "Setting up";
  if (/waiting/i.test(status)) return "Waiting";
  if (status) return "Working";
  if (thread.snoozedUntil) return "Woke";
  if (!thread.unread) return "";
  const last = thread.messages.at(-1);
  if (last?.role === "error") return isUserStop(last) ? "" : "Failed";
  return "Done";
}

function describe(thread: Thread, status: string, separateWorking: boolean, now: number) {
  const { archivedAt, settled, pinned, snoozedUntil, updated } = thread;
  const activity = activityLabel(thread, status);
  const attention = activity === "Input" || activity === "Approval" || activity === "Plan Ready";
  const sleeping = !attention && snoozedUntil && snoozedUntil > now;
  let section: Section = "Active";
  if (archivedAt) section = "Archived";
  else if (sleeping) section = "Snoozed";
  else if (settled) section = "Settled";
  else if (pinned) section = "Pinned";
  else if (status && separateWorking && !attention) section = "Working";
  const label = sleeping || archivedAt ? "" : activity;
  const time = archivedAt ?? snoozedUntil ?? (settled ? thread.settledAt : undefined) ?? updated;
  return { thread, section, label, time } as const;
}

/** The threads of the projects in `scope`. Without a scope, or with an empty one, all of them. */
export function inScope(threads: Thread[], scope?: readonly string[]) {
  return scope?.length ? threads.filter((thread) => scope.includes(thread.project)) : threads;
}

export function projectRows(
  threads: Thread[],
  /** Project names by project id. */
  names: Record<string, string>,
  status: Record<string, string>,
  prefs: RowPreferences,
  query: string,
  now: number,
) {
  const needle = query.trim().toLowerCase();
  const separateWorking = !prefs.folders && prefs.workingSection !== false;
  const buckets = new Map<Section, Row[]>(sections.map((section) => [section, []]));
  for (const t of threads) {
    const row = describe(t, status[t.id], separateWorking, now);
    if (
      needle &&
      !linkedPull(t)
        ?.number.toString()
        .includes(needle.replace(/^#(?=\d)/, "")) &&
      ![names[t.project] ?? "", t.title, t.provider, t.model, row.section, row.label, t.draft].some(
        (value) => value.toLowerCase().includes(needle),
      ) &&
      !t.messages.some((m) => m.text.toLowerCase().includes(needle))
    )
      continue;
    buckets.get(row.section)!.push(row);
  }
  for (const [section, rows] of buckets) {
    rows.sort((a, b) => {
      if (section === "Pinned" || section === "Active") {
        // Unplaced active threads rise to the top, while new pins follow manually ordered pins.
        const fallback = section === "Pinned" ? Infinity : -Infinity;
        const order = (a.thread.order ?? fallback) - (b.thread.order ?? fallback);
        if (order) return order;
        if (prefs.sort === "manual") return 0;
        if (prefs.sort === "created_at")
          return (b.thread.createdAt ?? b.time) - (a.thread.createdAt ?? a.time);
      }
      return section === "Snoozed" ? a.time - b.time : b.time - a.time;
    });
  }
  return buckets;
}

export function placement(section: "Active" | "Pinned" | "Settled" | "Archived", now: number): Edit {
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

export function reorder(
  rows: Row[],
  moved: string[],
  destination: "Active" | "Pinned",
  before?: string,
) {
  const ids = rows.map((r) => r.thread.id).filter((id) => !moved.includes(id));
  const index = before ? ids.indexOf(before) : -1;
  ids.splice(index < 0 ? ids.length : index, 0, ...moved);
  return new Map(
    ids.map((id, order) => [id, { ...(moved.includes(id) ? placement(destination, 0) : {}), order }]),
  );
}

// Undo only the edited fields, never messages, running state, drafts or open files.
export function inverse(threads: Thread[], edits: Map<string, Edit>) {
  const previous = new Map<string, Edit>();
  for (const t of threads) {
    const edit = edits.get(t.id);
    if (edit)
      previous.set(
        t.id,
        Object.fromEntries((Object.keys(edit) as (keyof Edit)[]).map((key) => [key, t[key]])),
      );
  }
  return previous;
}

export function snoozeOptions(now: Date) {
  const day = (offset: number, hour: number) =>
    new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour).getTime();
  const monday = 8 - (now.getDay() || 7);
  const items: [string, number][] = [
    ["In 1 hour", +now + 3600000],
    ["In 3 hours", +now + 10800000],
    ["This evening", day(0, 18)],
    ["Tomorrow", day(1, 9)],
  ];
  if (monday > 1) items.push(["Next week", day(monday, 9)]);
  return items.filter(([, time]) => time > +now);
}
