import { test, expect } from "bun:test";
import { createThread } from "../app/state";
import { previewTab, reconcileThread, mention } from "./tabs";
import { updateGroups } from "../../../packages/editor/groups";

function splitThread() {
  const path = "src/shared.ts";
  const t = {
    ...createThread("codex", { project: "/project" }),
    tabs: ["other.ts", path],
    active: path,
  };
  return { ...t, ...updateGroups(t, { type: "split", id: "main", newId: "right" }) };
}

test("split previews replace only the focused group's clean preview, keeping shared buffers alive", () => {
  const t = { ...splitThread(), preview: "src/shared.ts" };
  const next = previewTab(t, "first.ts", () => false);
  expect(next.editorGroups?.[0]).toEqual(t.editorGroups?.[0]);
  expect(next.editorGroups?.[1].tabs).toEqual(["first.ts"]);
  expect(next.tabs).toEqual(["other.ts", "src/shared.ts", "first.ts"]);
  expect(next.activeGroup).toBe("right");
  expect(next.active).toBe("first.ts");
  const replace = previewTab({ ...t, ...next }, "second.ts", () => false);
  expect(replace.preview).toBe("second.ts");
  expect(replace.tabs).toEqual(["other.ts", "src/shared.ts", "second.ts"]);
  const dirty = previewTab(t, "next.ts", () => true);
  expect(dirty.editorGroups?.[1].tabs).toEqual(["src/shared.ts", "next.ts"]);
  const pinned = updateGroups(t, { type: "pin", id: "right", path: t.preview });
  expect(previewTab({ ...t, ...pinned }, "next.ts", () => false).editorGroups?.[1].tabs).toEqual([
    "src/shared.ts",
    "next.ts",
  ]);
});

test("folder rename migrates both groups' selections, pins and preview, deletion removes the empty split", () => {
  const t = splitThread();
  const path = t.active;
  const views = [
    { start: 1, end: 3, top: 0, left: 0 },
    { start: 12, end: 12, top: 32, left: 0 },
  ];
  const groups = t.editorGroups!.map((g, i) => ({
    ...g,
    pinned: i === 0 ? [path] : [],
    views: { [path]: views[i] },
  }));
  const next = reconcileThread(
    { ...t, editorGroups: groups, preview: path },
    { kind: "rename", path: "src", to: "lib", directory: true },
    false,
  );
  expect(next.activeGroup).toBe("right");
  expect(next.tabs).toEqual(["other.ts", "lib/shared.ts"]);
  expect(next.active).toBe("lib/shared.ts");
  expect(next.preview).toBe(next.active);
  expect(next.editorGroups!.map((g) => g.active)).toEqual([next.active, next.active]);
  expect(next.editorGroups!.map((g) => g.pinned)).toEqual([[next.active], []]);
  expect(next.editorGroups!.map((g) => g.views)).toEqual(views.map((view) => ({ [next.active]: view })));
  const deleted = reconcileThread(next, { kind: "delete", path: next.active, directory: false }, false);
  expect(deleted.editorGroups).toHaveLength(1);
  expect(deleted.activeGroup).toBe("main");
  expect(deleted.active).toBe("other.ts");
  expect(deleted.preview).toBeUndefined();
  expect(deleted.editorGroups![0].views).toEqual({});
});

test("a group remembers which files it shows rendered through splits, renames, joins and closing", () => {
  const start = splitThread();
  const path = start.active;
  const shown = {
    ...start,
    ...updateGroups(start, { type: "render", id: "right", path, on: true }),
  };
  const rendered = (t: { editorGroups?: { rendered?: string[] }[] }) =>
    t.editorGroups!.map((g) => g.rendered ?? []);
  expect(rendered(shown)).toEqual([[], [path]]);
  expect(rendered(updateGroups(shown, { type: "split", id: "right", newId: "third" }))).toEqual([
    [],
    [path],
    [path],
  ]);
  const moved = reconcileThread(
    shown,
    { kind: "rename", path: "src", to: "lib", directory: true },
    false,
  );
  expect(rendered(moved)).toEqual([[], ["lib/shared.ts"]]);
  expect(rendered(updateGroups(shown, { type: "join", id: "right" }))).toEqual([[path]]);
  expect(rendered(updateGroups(shown, { type: "join", id: "main" }))).toEqual([[]]);
  const closed = updateGroups(shown, { type: "close", id: "right", path });
  expect(rendered(updateGroups(closed, { type: "open", path }))).toEqual([[]]);
  expect(rendered(updateGroups(shown, { type: "render", id: "right", path, on: false }))).toEqual([
    [],
    [],
  ]);
});

test("previews reuse a clean slot, preserve pinned tabs and never replace dirty buffers", () => {
  const t = {
    ...createThread("codex", { project: "/project" }),
    tabs: ["pinned", "preview"],
    preview: "preview",
    active: "preview",
  };
  expect(previewTab(t, "pinned", () => false)).toEqual({ active: "pinned" });
  expect(previewTab(t, "next", () => false).tabs).toEqual(["pinned", "next"]);
  expect(previewTab(t, "next", () => true).tabs).toEqual(["pinned", "preview", "next"]);
});

test("renaming and removing folders reconciles every thread, respecting path boundaries", () => {
  const tabs = ["SRC/a", "src/sub/b", "src-old/b"];
  const threads = tabs.map((active) => ({
    ...createThread("codex", { project: "/project" }),
    tabs,
    active,
    preview: "src/sub/b",
  }));
  const moved = threads.map((t) =>
    reconcileThread(t, { kind: "rename", path: "src", directory: true, to: "lib" }, true),
  );
  expect(moved.map((t) => t.active)).toEqual(["lib/a", "lib/sub/b", "src-old/b"]);
  for (const t of moved) {
    expect(t.preview).toBe("lib/sub/b");
    const next = reconcileThread(t, { kind: "delete", path: "lib/sub/b", directory: false }, true);
    expect(next.preview).toBeUndefined();
    expect(next.tabs).toEqual(["lib/a", "src-old/b"]);
    expect(next.tabs).toContain(next.active);
  }
});

test("mentions preserve spaces, brackets and Markdown punctuation", () => {
  expect(mention("docs/[Overview] (1).md")).toBe(
    "[&#91;Overview&#93; (1).md](docs/%5BOverview%5D%20%281%29.md)",
  );
  expect(mention("src")).toBe("[src](./src)");
});
