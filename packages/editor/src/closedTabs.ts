// Follows closedViewStore.ts and reopenClosedView.ts of T3 Code.
import { groupsOf, updateGroups, type HostTabs } from "./groups";
import type { ViewState } from "./model";

type ClosedFile = {
  thread: string;
  path: string;
  group: string;
  view?: ViewState;
  rendered?: boolean;
};
/** A file of a thread, or a page of its built-in browser. */
export type ClosedTab = ClosedFile | { thread: string; url: string };
type Owner = HostTabs & { id: string; archivedAt?: number };

const limit = 20;
export function rememberClosed(closed: ClosedTab[] = [], tab: ClosedTab) {
  const others = closed.filter(
    (old) =>
      !("path" in old && "path" in tab) ||
      old.thread !== tab.thread ||
      old.path !== tab.path ||
      old.group !== tab.group,
  );
  return [tab, ...others].slice(0, limit);
}

export function closedFile(thread: Owner, path: string, group: string): ClosedFile {
  const from = groupsOf(thread).find((g) => g.id === group);
  return {
    ...{ thread: thread.id, path, group },
    view: from && Object.hasOwn(from.views, path) ? from.views[path] : undefined,
    rendered: from?.rendered?.includes(path) || undefined,
  };
}

const homeOf = (thread: Owner, tab: ClosedFile) => {
  const groups = groupsOf(thread);
  const find = (id?: string) => groups.find((g) => g.id === id);
  return find(tab.group) ?? find(thread.activeGroup) ?? groups[0];
};

/** The tab closed last that can come back, and the list without it. Tabs of a thread that is gone wait. */
export function nextClosed(closed: ClosedTab[] = [], threads: Owner[]) {
  const rest: ClosedTab[] = [];
  for (const [index, tab] of closed.entries()) {
    const thread = threads.find((t) => t.id === tab.thread && !t.archivedAt);
    if (!thread) rest.push(tab);
    else if (!("path" in tab) || !homeOf(thread, tab).tabs.includes(tab.path))
      return { tab, closed: [...rest, ...closed.slice(index + 1)] };
  }
  return { closed: rest };
}

export function reopenFile(thread: Owner, tab: ClosedFile): HostTabs {
  const { path, view } = tab;
  const { id } = homeOf(thread, tab);
  const steps = [
    { type: "open", id, path } as const,
    ...(view ? [{ type: "view", id, path, view } as const] : []),
    ...(tab.rendered ? [{ type: "render", id, path, on: true } as const] : []),
  ];
  return steps.reduce<HostTabs>((tabs, step) => updateGroups(tabs, step), thread);
}
