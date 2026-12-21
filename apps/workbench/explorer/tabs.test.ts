import { test, expect } from "bun:test";
import { createThread } from "../state";
import { previewTab, reconcileThread, mention } from "./tabs";

test("previews reuse a clean slot, preserve pinned tabs and never replace dirty buffers", () => {
  const t = {
    ...createThread("codex"),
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
    ...createThread("codex"),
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
