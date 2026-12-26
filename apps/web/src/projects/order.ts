// The orders and the groups follow T3 Code's Sidebar.logic.ts and projectGrouping.ts. See
// licenses/t3code.txt.
import type { GroupingRule, Preferences } from "@w-code/preferences";
import type { Project, Thread } from "@w-code/contracts";
import type { ProjectRemote } from "@w-code/contracts/project";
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

type GroupingPreferences = Pick<Preferences, "projectGrouping" | "projectGroupingRules">;
/** How the project `id` joins others: by its own rule, or by the setting for all projects. */
export const groupingRule = (id: string, prefs: GroupingPreferences): GroupingRule =>
  prefs.projectGroupingRules[id] ?? (prefs.projectGrouping ? "repository" : "separate");

/** What the projects that belong together have in common, by project id. */
export const groupKeys = (
  remotes: Readonly<Record<string, ProjectRemote>>,
  prefs: GroupingPreferences,
): Record<string, string> =>
  Object.fromEntries(
    Object.entries(remotes).flatMap(([id, { address, path }]) => {
      const rule = groupingRule(id, prefs);
      if (rule === "separate") return [];
      return [[id, rule === "repository_path" && path ? address + "::" + path : address]];
    }),
  );

/** `sorted` as groups of the projects that have the same key in `keys`. */
export function groupProjects(
  sorted: readonly Project[],
  /** The same projects in the order they were added, so activity never renames a group. */
  added: readonly Project[],
  keys: Readonly<Record<string, string>>,
): ProjectGroup[] {
  const groups = Map.groupBy(orderProjects(added), ({ id }) => keys[id] ?? "id " + id);
  const taken = new Set<string>();
  return sorted.flatMap(({ id }) => {
    const key = keys[id] ?? "id " + id;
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
