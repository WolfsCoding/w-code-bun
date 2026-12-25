import { updateGroups } from "../../../packages/editor/groups";
import type { ExplorerOperation, Thread } from "../../../packages/protocol";

export type PathChange = Extract<ExplorerOperation, { directory: boolean }>;
export function contains(parent: string, path: string, windows: boolean) {
  const name = windows ? path.toLowerCase() : path;
  const root = windows ? parent.toLowerCase() : parent;
  return name === root || name.startsWith(root + "/");
}

export function previewTab(t: Thread, path: string, dirty: (path: string) => boolean): Partial<Thread> {
  if (t.editorGroups?.length) {
    const current = t.editorGroups.find((g) => g.id === t.activeGroup) ?? t.editorGroups[0];
    const previous = t.preview;
    let next = updateGroups(t, { type: "open", path, id: current.id });
    if (t.tabs.includes(path)) return next;
    if (
      previous &&
      current.tabs.includes(previous) &&
      !current.pinned.includes(previous) &&
      !dirty(previous)
    )
      next = updateGroups(next, { type: "close", path: previous, id: current.id });
    return { ...next, preview: path };
  }
  if (t.tabs.includes(path)) return { active: path };
  const previous = t.preview;
  const replace = previous && t.tabs.includes(previous) && !dirty(previous);
  return {
    active: path,
    preview: path,
    tabs: replace ? t.tabs.map((p) => (p === previous ? path : p)) : [...t.tabs, path],
  };
}

export function reconcileThread(t: Thread, op: PathChange, windows: boolean): Thread {
  const change = (p: string) =>
    !contains(op.path, p, windows) ? p : op.kind === "delete" ? "" : op.to + p.slice(op.path.length);
  const groups = t.editorGroups
    ?.map((g) => {
      const tabs = g.tabs.map(change).filter(Boolean);
      return {
        ...g,
        tabs,
        active: change(g.active) || tabs.at(-1) || "",
        pinned: g.pinned.map(change).filter(Boolean),
        rendered: g.rendered?.map(change).filter(Boolean),
        views: Object.fromEntries(
          Object.entries(g.views).flatMap(([p, v]) => (change(p) ? [[change(p), v]] : [])),
        ),
      };
    })
    .filter((g) => g.tabs.length);
  const focused = groups?.find((g) => g.id === t.activeGroup) ?? groups?.[0];
  const tabs = [...new Set(t.tabs.map(change).filter(Boolean))];
  return {
    ...t,
    tabs,
    editorGroups: groups,
    activeGroup: focused?.id,
    active: focused?.active || change(t.active) || tabs.at(-1) || "",
    preview: t.preview ? change(t.preview) || undefined : undefined,
  };
}

export function mention(path: string) {
  // T3's composerTrigger.ts syntax, including numeric bracket entities for TeX.
  const label = path
    .split("/")
    .at(-1)!
    .replace(/[\\[\]*_~&`<]/g, (c) => (c === "[" ? "&#91;" : c === "]" ? "&#93;" : "\\" + c));
  const destination = encodeURI(path).replace(
    /[()&#?]/g,
    (c) => "%" + c.charCodeAt(0).toString(16).toUpperCase(),
  );
  return (
    "[" + label + "](" + (!path.includes("/") && !path.includes(".") ? "./" : "") + destination + ")"
  );
}
