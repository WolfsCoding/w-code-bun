import type { ViewState } from "./model";

export type EditorGroup = {
  id: string;
  tabs: string[];
  active: string;
  pinned: string[];
  views: Record<string, ViewState>;
  /** The files with a source that show their preview instead. */
  rendered?: string[];
  size?: number;
};
export type HostTabs = {
  tabs: string[];
  active: string;
  editorGroups?: EditorGroup[];
  activeGroup?: string;
};
export type GroupAction =
  | { type: "open" | "close" | "pin"; path: string; id?: string }
  | { type: "render"; path: string; id?: string; on: boolean }
  | { type: "view"; id: string; path: string; view: ViewState }
  | { type: "resize"; id: string; left: number; right: number }
  | { type: "focus" | "join"; id: string }
  | { type: "split"; id: string; newId: string };

export function groupsOf(thread: HostTabs): EditorGroup[] {
  return thread.editorGroups?.length
    ? thread.editorGroups
    : [{ id: "main", tabs: thread.tabs, active: thread.active, pinned: [], views: {} }];
}

// The host still exposes the focused path and union of all open paths for extensions,
// attachment commands and shared dirty-buffer lifetime. Each view is group-specific.
export function updateGroups(thread: HostTabs, action: GroupAction): HostTabs {
  const groups = groupsOf(thread).slice();
  let activeGroup = thread.activeGroup ?? groups[0].id;
  const index = groups.findIndex((g) => g.id === (action.id ?? activeGroup));
  if (index < 0) return thread;
  const current = groups[index];
  const next = { ...current };
  groups[index] = next;
  switch (action.type) {
    case "open":
      if (!next.tabs.includes(action.path)) next.tabs = [...next.tabs, action.path];
      next.active = action.path;
      activeGroup = next.id;
      break;
    case "focus":
      activeGroup = next.id;
      break;
    case "view":
      if (!next.tabs.includes(action.path)) return thread;
      next.views = { ...next.views, [action.path]: action.view };
      break;
    case "render": {
      const rest = (next.rendered ?? []).filter((p) => p !== action.path);
      next.rendered = action.on ? [...rest, action.path] : rest;
      break;
    }
    case "split":
      if (!next.active) return thread;
      groups.splice(index + 1, 0, {
        id: action.newId,
        tabs: [next.active],
        active: next.active,
        pinned: next.pinned.filter((p) => p === next.active),
        views: Object.hasOwn(next.views, next.active) ? { [next.active]: next.views[next.active] } : {},
        rendered: next.rendered?.filter((p) => p === next.active),
      });
      activeGroup = action.newId;
      break;
    case "resize":
      if (!groups[index + 1]) return thread;
      next.size = action.left;
      groups[index + 1] = { ...groups[index + 1], size: action.right };
      break;
    case "pin": {
      const path = action.path;
      next.pinned = next.pinned.includes(path)
        ? next.pinned.filter((p) => p !== path)
        : [...next.pinned, path];
      next.tabs = [...next.pinned, ...next.tabs.filter((p) => !next.pinned.includes(p))];
      break;
    }
    case "join": {
      const tabs = [...new Set(groups.flatMap((g) => g.tabs))];
      next.rendered = groups.flatMap((g) =>
        (g.rendered ?? []).filter((p) => g === next || !current.tabs.includes(p)),
      );
      next.pinned = [...new Set(groups.flatMap((g) => g.pinned))];
      next.tabs = [...next.pinned, ...tabs.filter((p) => !next.pinned.includes(p))];
      next.views = { ...Object.assign({}, ...groups.map((g) => g.views)), ...next.views };
      delete next.size;
      groups.splice(0, groups.length, next);
      activeGroup = next.id;
      break;
    }
    case "close": {
      const place = next.tabs.indexOf(action.path);
      next.tabs = next.tabs.filter((p) => p !== action.path);
      next.pinned = next.pinned.filter((p) => p !== action.path);
      next.rendered = next.rendered?.filter((p) => p !== action.path);
      next.views = { ...next.views };
      delete next.views[action.path];
      if (next.active === action.path) next.active = next.tabs[place] ?? next.tabs.at(-1) ?? "";
      if (!next.tabs.length && groups.length > 1) {
        groups.splice(index, 1);
        if (next.id === activeGroup) activeGroup = (groups[index] ?? groups.at(-1)!).id;
      }
    }
  }
  return {
    editorGroups: groups,
    activeGroup,
    active: groups.find((g) => g.id === activeGroup)!.active,
    tabs: [...new Set(groups.flatMap((g) => g.tabs))],
  };
}
