// Placement follows wc-threads/src/inbox.ts and navigation.ts. See licenses/code-oss.txt.
import type { Project, State, Thread } from "../../../packages/protocol";
import type { SnoozePreset } from "../../../packages/preferences/snooze";
import { isUserStop } from "../chat/work";
import type { TimeFormat } from "../app/time";
import type { MessageHit, MessageHits } from "../palette/messages";
import { joinPinned } from "./groups";

export const sections = ["Pinned", "Active", "Working", "Snoozed", "Settled", "Archived"] as const;
export type Section = (typeof sections)[number];
export type Preferences = NonNullable<State["threadbar"]>;
// Device settings are inputs only. Never copy them into the per-project overrides.
export type SidebarPreferences = {
  projectOrder?: "updated_at" | "created_at" | "manual";
  projectGrouping?: boolean;
  workingSection?: boolean;
  confirmUnpin?: boolean;
  confirmArchive?: boolean;
  confirmDelete?: boolean;
  snoozePresets?: SnoozePreset[];
  timeFormat?: TimeFormat;
  twoLineFolderRows?: boolean;
};
type RowPreferences = {
  folders?: boolean;
  sort?: SidebarPreferences["projectOrder"];
  workingSection?: boolean;
};
export type Edit = Partial<
  Pick<
    Thread,
    | "pinned"
    | "settled"
    | "settledAt"
    | "snoozedUntil"
    | "archivedAt"
    | "unread"
    | "order"
    | "title"
    | "group"
  >
>;
export type Row = ReturnType<typeof describe> & {
  /** Shown below the thread whose task it works on. */
  nested?: boolean;
  /** The message a search found it by, when nothing else about it matched. */
  hit?: MessageHit;
};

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
  if (/starting|preparing|queued|connecting/i.test(status)) return "Setting up";
  if (/waiting/i.test(status)) return "Waiting";
  if (status) return "Working";
  if (thread.snoozedUntil) return "Woke";
  if (!thread.unread) return "";
  const last = thread.messages.at(-1);
  if (last?.role === "error") return isUserStop(last) ? "" : last.limit ? "Limited" : "Failed";
  return "Done";
}

function describe(thread: Thread, status: string, separateWorking: boolean, now: number) {
  const { archivedAt, settled, pinned, snoozedUntil, updated } = thread;
  const activity = activityLabel(thread, status);
  const attention = activity === "Input" || activity === "Approval";
  const sleeping = !attention && snoozedUntil && snoozedUntil > now;
  let section: Section = "Active";
  if (archivedAt) section = "Archived";
  else if (sleeping) section = "Snoozed";
  else if (settled) section = "Settled";
  else if (pinned) section = "Pinned";
  else if (status && separateWorking && !attention && !thread.group) section = "Working";
  const label = sleeping || archivedAt ? "" : activity;
  const time = archivedAt ?? snoozedUntil ?? (settled ? thread.settledAt : undefined) ?? updated;
  return { thread, section, label, time } as const;
}

/** The threads of the projects in `scope`. Without a scope, or with an empty one, all of them. */
export function inScope(threads: Thread[], scope?: readonly string[]) {
  return scope?.length ? threads.filter((thread) => scope.includes(thread.project)) : threads;
}

/** `scope` with `id` added, or taken out when it is already there. */
export function toggleScope(scope: readonly string[] | undefined, id: string) {
  const current = scope ?? [];
  return current.includes(id) ? current.filter((item) => item !== id) : [...current, id];
}

/** The row Ctrl+1 to Ctrl+9 stands for, counted from 0. */
export const jumpIndex = (
  e: Pick<KeyboardEvent, "ctrlKey" | "metaKey" | "altKey" | "shiftKey" | "key">,
) =>
  (e.ctrlKey || e.metaKey) && !e.altKey && !e.shiftKey && /^[1-9]$/.test(e.key)
    ? Number(e.key) - 1
    : undefined;

const folded = (text: string) => text.normalize("NFC").toLowerCase();

/** Projects whose name contains `query`, or whose folder does when `paths` is set. */
export function matchProjects<P extends Pick<Project, "name" | "root">>(
  projects: readonly P[],
  query: string,
  paths = false,
) {
  const term = folded(query.trim());
  if (!term) return [...projects];
  return projects.filter(
    (project) => folded(project.name).includes(term) || (paths && folded(project.root).includes(term)),
  );
}

/** What the project picker lists: the selected thread's project first. */
export function pickerProjects<P extends Pick<Project, "id">>(projects: readonly P[], current?: string) {
  const first = projects.find((project) => project.id === current);
  return first ? [first, ...projects.filter((project) => project !== first)] : [...projects];
}

/**
 * The project the header's New Thread starts in, or null when the user has to pick one.
 * A sidebar filtered to one project already says where the thread belongs. Shift asks for
 * the selected thread's project.
 */
export function newThreadProject(input: {
  shift: boolean;
  projects: readonly Pick<Project, "id">[];
  scope?: readonly string[];
  /** The selected thread's project. */
  current?: string;
}) {
  const { shift, projects, scope = [], current } = input;
  const scoped = projects.filter((project) => scope.includes(project.id));
  if (!shift && scoped.length === 1) return scoped[0].id;
  const only = projects.length === 1 ? projects[0].id : null;
  if (!shift && !only) return null;
  return projects.find((project) => project.id === current)?.id ?? only;
}

export function projectRows(
  threads: Thread[],
  /** Project names by project id. */
  names: Record<string, string>,
  status: Record<string, string>,
  prefs: RowPreferences,
  query: string,
  now: number,
  hits?: MessageHits,
) {
  const needle = query.trim().toLowerCase();
  const separateWorking = !prefs.folders && prefs.workingSection !== false;
  const buckets = new Map<Section, Row[]>(sections.map((section) => [section, []]));
  for (const t of threads) {
    const row: Row = describe(t, status[t.id], separateWorking, now);
    if (
      needle &&
      !linkedPull(t)
        ?.number.toString()
        .includes(needle.replace(/^#(?=\d)/, "")) &&
      ![names[t.project] ?? "", t.title, t.provider, t.model, row.section, row.label, t.draft].some(
        (value) => value.toLowerCase().includes(needle),
      ) &&
      !t.messages.some((m) => m.role === "error" && m.text.toLowerCase().includes(needle)) &&
      !(row.hit = hits?.get(t.id))
    )
      continue;
    buckets.get(row.section)!.push(row);
  }
  const { pinned, active } = joinPinned(buckets.get("Pinned")!, buckets.get("Active")!);
  buckets.set("Pinned", pinned).set("Active", active);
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
  return nestDelegates(buckets, status, !!prefs.folders);
}

/**
 * Puts the threads that work on a task of another one below it, in its section. One the user
 * placed keeps its place, and one that is busy never hides in a section that is put away.
 */
function nestDelegates(
  buckets: Map<Section, Row[]>,
  status: Record<string, string>,
  sameProject: boolean,
) {
  const rows = new Map([...buckets.values()].flat().map((row) => [row.thread.id, row]));
  const placed = (row: Row) => !["Active", "Working"].includes(row.section);
  const parentOf = (row: Row) => {
    const { agent, parent: id = "", project } = row.thread;
    const parent = agent === "delegate" && !placed(row) ? rows.get(id) : undefined;
    return sameProject && parent?.thread.project !== project ? undefined : parent;
  };
  const putAway = (row: Row): boolean => {
    const parent = parentOf(row);
    return parent ? putAway(parent) : placed(row) && row.section !== "Pinned";
  };
  const children = new Map<Row, Row[]>();
  const nested = new Set<Row>();
  for (const row of rows.values()) {
    const parent = parentOf(row);
    if (!parent || (status[row.thread.id] && putAway(row))) continue;
    children.set(parent, [...(children.get(parent) ?? []), row]);
    nested.add(row);
  }
  const withChildren = (row: Row): Row[] => [
    row,
    ...(children.get(row) ?? [])
      .sort((a, b) => (a.thread.createdAt ?? 0) - (b.thread.createdAt ?? 0))
      .flatMap(withChildren)
      .map((child) => ({ ...child, section: row.section, nested: true })),
  ];
  return new Map(
    [...buckets].map(([section, all]) => [
      section,
      all.filter((row) => !nested.has(row)).flatMap(withChildren),
    ]),
  );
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
