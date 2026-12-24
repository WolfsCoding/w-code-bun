import { expect, test } from "bun:test";
import type { Thread } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { blocks, createGroup, groupLabel, joinable } from "./groups";
import { projectRows, reorder, type Section } from "./model";

const search = { id: "search", name: "Search" };
const ship = { id: "ship", name: "Release" };
const thread = (id: string, createdAt: number, extra: Partial<Thread> = {}): Thread => ({
  ...createThread("codex", { project: "orbit" }),
  id,
  title: id,
  createdAt,
  updated: createdAt,
  ...extra,
});
const rowsOf = (threads: Thread[], section: Section, status: Record<string, string> = {}) =>
  projectRows(threads, {}, status, {}, "", 100).get(section)!;
const list = (threads: Thread[], section: Section, status?: Record<string, string>) =>
  blocks(section, rowsOf(threads, section, status)).map(({ group, rows }) => [
    group?.name,
    ...rows.map(({ thread }) => thread.id),
  ]);

test("Active lists groups first, and their threads stay in place while they run", () => {
  const threads = [
    thread("a", 1, { group: search, updated: 90 }),
    thread("loose", 9),
    thread("b", 5, { group: search }),
    thread("c", 7, { group: ship }),
  ];
  const expected = [
    ["Release", "c"],
    ["Search", "a", "b"],
    [undefined, "loose"],
  ];
  expect(list(threads, "Active")).toEqual(expected);
  expect(list(threads, "Active", { b: "Running" })).toEqual(expected);
  expect(rowsOf(threads, "Working", { b: "Running" })).toEqual([]);
});

test("a pinned member keeps its group in Pinned, and other sections list their own part", () => {
  const threads = [
    thread("a", 1, { group: search, pinned: true }),
    thread("b", 2, { group: search }),
    thread("asleep", 3, { group: search, snoozedUntil: 200 }),
    thread("pin", 4, { pinned: true }),
    thread("old", 5, { settled: true, settledAt: 9 }),
    thread("done", 6, { group: ship, settled: true, settledAt: 8 }),
    thread("older", 7, { settled: true, settledAt: 7 }),
    thread("too", 8, { group: ship, settled: true, settledAt: 6 }),
  ];
  expect(list(threads, "Pinned")).toEqual([
    [undefined, "pin"],
    ["Search", "a", "b"],
  ]);
  expect(list(threads, "Active")).toEqual([]);
  expect(list(threads, "Snoozed")).toEqual([["Search", "asleep"]]);
  expect(list(threads, "Settled")).toEqual([
    [undefined, "old"],
    ["Release", "done", "too"],
    [undefined, "older"],
  ]);
});

test("a dragged order holds for the threads of a group and for the groups", () => {
  const threads = [
    thread("a", 1, { group: search }),
    thread("b", 2, { group: search }),
    thread("c", 3, { group: ship }),
  ];
  const all = blocks("Active", rowsOf(threads, "Active")).flatMap(({ rows }) => rows);
  const place = (moved: string[], before?: string) => {
    const edits = reorder(all, moved, "Active", before);
    return list(
      threads.map((t) => ({ ...t, ...edits.get(t.id) })),
      "Active",
    );
  };
  expect(place(["b"], "a")).toEqual([
    ["Release", "c"],
    ["Search", "b", "a"],
  ]);
  expect(place(["a", "b"], "c")).toEqual([
    ["Search", "a", "b"],
    ["Release", "c"],
  ]);
});

test("offers the groups with open threads that not all of the threads are in", () => {
  const threads = [
    thread("a", 1, { group: search }),
    thread("b", 2, { group: { id: "app", name: "App" } }),
    thread("c", 3, { group: ship, settled: true }),
    thread("d", 4),
  ];
  const names = (...ids: string[]) => joinable(threads, ids).map(({ name }) => name);
  expect(names("d")).toEqual(["App", "Search"]);
  expect(names("a")).toEqual(["App"]);
  expect(names("a", "d")).toEqual(["App", "Search"]);
  expect(createGroup("  " + "x".repeat(99)).name).toHaveLength(80);
});

test("a closed group shows what needs the user first", () => {
  const threads = [
    thread("a", 1, { group: search, unread: true }),
    thread("b", 2, { group: search }),
    thread("c", 3, { group: search }),
  ];
  const label = (status: Record<string, string>) => groupLabel(rowsOf(threads, "Active", status));
  expect(label({ b: "Running", c: "Waiting for input" })).toBe("Input");
  expect(label({ b: "Running" })).toBe("Working");
  expect(label({})).toBe("Done");
  expect(groupLabel(rowsOf([threads[1]], "Active"))).toBe("");
});
