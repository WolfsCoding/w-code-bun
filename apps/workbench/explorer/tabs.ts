import type { ExplorerOperation, Thread } from "../../../packages/protocol";

export type PathChange = Exclude<ExplorerOperation, { kind: "mkdir" }>;
export function contains(parent: string, path: string, windows: boolean) {
  const name = windows ? path.toLowerCase() : path;
  const root = windows ? parent.toLowerCase() : parent;
  return name === root || name.startsWith(root + "/");
}

export function previewTab(t: Thread, path: string, dirty: (path: string) => boolean) {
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
  const tabs = [...new Set(t.tabs.map(change).filter(Boolean))];
  return {
    ...t,
    tabs,
    active: change(t.active) || tabs.at(-1) || "",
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
