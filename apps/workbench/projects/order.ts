// The orders and the groups follow T3 Code's Sidebar.logic.ts and projectGrouping.ts. See
// licenses/t3code.txt.
import type { Preferences } from "../../../packages/preferences";
import type { Project, Thread } from "../../../packages/protocol";
import { keepOrder, orderProjects } from "./model";

/** When the user last wrote in a thread, or when it was made. */
function touched(thread: Thread, order: "updated_at" | "created_at") {
  const last =
    order === "updated_at" ? thread.messages.findLast((message) => message.role === "user") : undefined;
  if (last) return last.createdAt ?? thread.updated;
  return thread.createdAt ?? thread.updated;
}

/**
 * The projects as the user wants them, pinned ones first. A project counts from its latest thread,
 * and without one it follows the others in the order the projects were added.
 */
export function sortProjects(
  projects: readonly Project[],
  threads: readonly Thread[],
  order: Preferences["projectOrder"],
  manual: readonly string[] = [],
) {
  if (order === "manual") return orderProjects(keepOrder(projects, manual));
  const latest = new Map<string, number>();
  for (const thread of threads)
    if (!thread.archivedAt)
      latest.set(thread.project, Math.max(latest.get(thread.project) ?? 0, touched(thread, order) ?? 0));
  const time = (project: Project) => latest.get(project.id) ?? 0;
  return orderProjects([...projects].sort((a, b) => time(b) - time(a)));
}

/** One project, or several folders of the same repository. The first one names the group. */
export type ProjectGroup = [Project, ...Project[]];

/** `sorted` as groups of the projects that have the same address in `remotes`. */
export function groupProjects(
  sorted: readonly Project[],
  /** The same projects in the order they were added, so activity never renames a group. */
  added: readonly Project[],
  remotes: Readonly<Record<string, string>>,
): ProjectGroup[] {
  const groups = Map.groupBy(orderProjects(added), ({ id }) => remotes[id] ?? "id " + id);
  const taken = new Set<string>();
  return sorted.flatMap(({ id }) => {
    const key = remotes[id] ?? "id " + id;
    const members = groups.get(key);
    if (taken.has(key) || !members) return [];
    taken.add(key);
    return [members as ProjectGroup];
  });
}

/** What the sidebar remembers a group by, whichever of its projects names it. */
export const groupId = (group: readonly Project[]) => group.map(({ id }) => id).sort()[0];
export const isPinnedGroup = (group: readonly Project[]) => group.some(({ pinned }) => pinned);

/** The ids of all projects once the group at `from` is before the one that is at `to` now. */
export const placeGroup = (groups: readonly ProjectGroup[], from: number, to: number) =>
  groups
    .toSpliced(from, 1)
    .toSpliced(to - Number(to > from), 0, groups[from])
    .flat()
    .map(({ id }) => id);
