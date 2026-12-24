import { expect, test } from "bun:test";
import type { Thread } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { baseOf, freeBranch, moveTo, previousWorktree, startsInWorktree } from "./start";

const start = {
  bases: [
    { ref: "main", commit: "1" },
    { ref: "topic", commit: "2" },
  ],
  base: "main",
  trees: [
    { path: "/orbit", branch: "main" },
    { path: "/trees/a", branch: "a" },
    { path: "/trees/b", branch: "b" },
  ],
};
const thread = (change: Partial<Thread> = {}): Thread => ({
  ...createThread("codex", { project: "orbit" }),
  ...change,
});

test("a new branch gets a name that Git can add beside the others", () => {
  expect(freeBranch("feat/search", ["main"])).toBe("feat/search");
  expect(freeBranch("feat/search", ["Feat/Search", "feat/search-2"])).toBe("feat/search-3");
  expect(freeBranch("feat", ["feat/search"])).toBe("feat-2");
  expect(freeBranch("feat/search", ["feat"])).toBe("feat-search");
});

test("the picked branch is the base, and one that is gone is an error", () => {
  expect(baseOf(start)).toBe(start.bases[0]);
  expect(baseOf(start, "topic")).toBe(start.bases[1]);
  expect(() => baseOf(start, "gone")).toThrow("no branch gone anymore");
});

test("only an unsent thread gets a worktree, and its own choice beats the setting", () => {
  const checkout = { threadStart: "checkout" } as const;
  const worktree = { threadStart: "worktree" } as const;
  expect(startsInWorktree(thread(), checkout)).toBeFalse();
  expect(startsInWorktree(thread(), worktree)).toBeTrue();
  expect(startsInWorktree(thread({ start: { kind: "checkout" } }), worktree)).toBeFalse();
  expect(startsInWorktree(thread({ start: { kind: "worktree" } }), checkout)).toBeTrue();
  expect(startsInWorktree(thread({ worktree: "/trees/a" }), worktree)).toBeFalse();
  expect(startsInWorktree(thread({ messages: [{ role: "user", text: "Hi" }] }), worktree)).toBeFalse();
  expect(startsInWorktree(thread({ queue: [{ id: "1", text: "Hi" }] }), worktree)).toBeFalse();
});

test("the previous worktree is the last one used that is still there", () => {
  const threads = [
    thread({ worktree: "/trees/a", updated: 1 }),
    thread({ worktree: "/trees/b", updated: 2 }),
    thread({ worktree: "/trees/gone", updated: 3 }),
    thread({ worktree: "/trees/a", updated: 4, project: "other" }),
    thread({ worktree: "/trees/a", updated: 5, archivedAt: 5 }),
  ];
  expect(previousWorktree(thread(), threads, start)?.branch).toBe("b");
  expect(previousWorktree(thread({ worktree: "/trees/b" }), threads, start)?.branch).toBe("a");
  expect(previousWorktree(thread(), [], start)).toBeUndefined();
});

test("a thread that moves leaves its open files, and one that stays keeps them", () => {
  const open = thread({ tabs: ["a.ts"], active: "a.ts" });
  expect({ ...open, ...moveTo(open, "/trees/a") }).toMatchObject({ worktree: "/trees/a", tabs: [] });
  expect(moveTo(open)).toEqual({});
});
