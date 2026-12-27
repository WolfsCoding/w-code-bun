import { expect, test } from "bun:test";
import type { Thread } from "@w-code/contracts";
import { createThread, isBlank, titleOf } from "../app/state";
import {
  finishRun,
  inScope,
  inverse,
  matchProjects,
  newThreadNoProjectIndex,
  newThreadProject,
  pickerProjects,
  placement,
  projectRows,
  reorder,
  toggleScope,
} from "./model";

const names = { "/orbit": "orbit", "/comet": "comet" };
const thread = (n: number) => ({
  ...createThread("codex", { project: "/orbit" }),
  id: String(n),
  title: "Item " + n,
  updated: n,
  createdAt: 100 - n,
});
test("a new thread is blank until it holds a draft, a message or anything else to return to", () => {
  const blank = createThread("codex", { project: "/orbit" });
  expect(isBlank(blank)).toBeTrue();
  expect(isBlank({ ...blank, draft: " \n", attachments: [], queue: [], tabs: ["a.ts"] })).toBeTrue();
  for (const change of [
    { draft: "Fix" },
    { attachments: [{ name: "/lib", folder: true as const }] },
    { messages: [{ role: "user" as const, text: "Fix" }] },
    { title: "Renamed" },
    { pinned: true },
    { archivedAt: 1 },
  ])
    expect(isBlank({ ...blank, ...change })).toBeFalse();
});
test("a thread that was never sent goes by what it holds", () => {
  const draft = createThread("codex", { project: "/orbit" });
  expect(titleOf({ ...draft, draft: "\nFix the search\nand the tags" })).toBe("Fix the search");
  const file = { name: "a.ts", text: "" };
  expect(titleOf({ ...draft, attachments: [file] })).toBe("1 attachment");
  expect(titleOf({ ...draft, attachments: [file, file] })).toBe("2 attachments");
  const sent = { ...draft, title: "Search", messages: [{ role: "user" as const, text: "Fix" }] };
  expect(titleOf({ ...sent, draft: "And the tags" })).toBe("Search");
});
test("working, pinned, settled and snoozed placement and wake times", () => {
  const threads = [
    thread(1),
    { ...thread(2), pinned: true },
    { ...thread(3), settled: true },
    { ...thread(5), snoozedUntil: 501 },
    { ...thread(6), snoozedUntil: 451 },
    { ...thread(7), snoozedUntil: 100, pinned: true },
  ];
  const status = { 1: "Working…", 2: "Starting…" };
  const rows = projectRows(threads, names, status, {}, "", 200);
  expect(rows.get("Working")![0].label).toBe("Working");
  expect(rows.get("Pinned")!.map((r) => r.label)).toEqual(["Woke", "Setting up"]);
  expect(rows.get("Settled")![0].thread.id).toBe("3");
  expect(rows.get("Snoozed")!.map((r) => r.thread.id)).toEqual(["6", "5"]);
  expect(projectRows(threads, names, status, { folders: true }, "", 200).get("Active")![0].label).toBe(
    "Working",
  );
});
test("threads that work on a task of another one show below it", () => {
  const child = (n: number, parent: number) => ({
    ...thread(n),
    agent: "delegate" as const,
    parent: String(parent),
    createdAt: n,
  });
  const shown = (list: Thread[], status = {}, folders = false, query = "") =>
    Object.fromEntries(
      [...projectRows(list, names, status, { folders }, query, 200)]
        .filter(([, rows]) => rows.length)
        .map(([section, rows]) => [
          section,
          rows.map((row) => (row.nested ? "> " : "") + row.thread.id).join(" "),
        ]),
    );
  const parent = { ...thread(1), pinned: true };
  const list = [thread(9), child(4, 1), child(3, 1), parent, child(5, 4)];
  expect(shown(list, { 4: "Working…" })).toEqual({ Pinned: "1 > 3 > 4 > 5", Active: "9" });
  // An unanswered card must stay visible even when the parent's Working section is collapsed.
  const family = [thread(1), child(2, 1), child(3, 2)];
  for (const waiting of ["Needs approval", "Waiting for input"]) {
    expect(shown(family, { 1: "Working…", 3: waiting })).toEqual({ Active: "3", Working: "1 > 2" });
    expect(shown(family, { 1: "Working…", 2: waiting })).toEqual({ Active: "2 > 3", Working: "1" });
  }
  expect(shown(family, { 1: "Working…", 2: "Working…" })).toEqual({ Working: "1 > 2 > 3" });
  // They leave with the parent, except while they work.
  const settled = [{ ...thread(1), settled: true }, child(3, 1), child(4, 1)];
  expect(shown(settled, { 4: "Working…" })).toEqual({ Working: "4", Settled: "1 > 3" });
  // One the user placed, or whose parent is gone or not in sight, stands alone.
  expect(shown([parent, { ...child(3, 1), settled: true }])).toEqual({ Pinned: "1", Settled: "3" });
  expect(shown([child(3, 1)])).toEqual({ Active: "3" });
  expect(shown([parent, child(3, 1)], {}, false, "Item 3")).toEqual({ Active: "3" });
  expect(shown([parent, { ...child(3, 1), project: "/comet" }], {}, true)).toEqual({
    Pinned: "1",
    Active: "3",
  });
});
test("attention returns a sleeping thread to Active and linked PRs are searchable", () => {
  const threads = [
    {
      ...thread(1),
      snoozedUntil: 500,
      pullRequests: [
        {
          number: 42,
          repository: "test/repo",
          title: "Test",
          url: "https://github.com/test/repo/pull/42",
          state: "open" as const,
          draft: false,
        },
      ],
    },
  ];
  for (const [status, label] of [
    ["Pending approval", "Approval"],
    ["Awaiting input", "Input"],
  ] as const) {
    const active = projectRows(threads, names, { 1: status }, {}, "#42", 200).get("Active")!;
    expect(active.map((r) => r.label)).toEqual([label]);
  }
});
test("questions and approvals stay in place while ordinary waits use Working", () => {
  const rows = projectRows(
    [thread(1), { ...thread(2), pinned: true }, thread(3), thread(4)],
    names,
    { 1: "Waiting for input", 2: "Waiting for input", 3: "Waiting", 4: "Needs approval" },
    {},
    "",
    200,
  );
  expect(rows.get("Active")!.map((row) => row.label)).toEqual(["Approval", "Input"]);
  expect(rows.get("Pinned")!.map((row) => row.label)).toEqual(["Input"]);
  expect(rows.get("Working")!.map((row) => row.label)).toEqual(["Waiting"]);
});
test("activity and creation order, manual reorder, clearing placement and non-destructive undo", () => {
  const threads = [thread(1), thread(2), thread(3)];
  const rows = projectRows(threads, names, {}, {}, "", 200).get("Active")!;
  expect(rows.map((r) => r.thread.id)).toEqual(["3", "2", "1"]);
  expect(
    projectRows(threads, names, {}, { sort: "created_at" }, "", 200)
      .get("Active")!
      .map((r) => r.thread.id),
  ).toEqual(["1", "2", "3"]);
  const edits = reorder(rows, ["1"], "Active", "3");
  const undo = inverse(threads, edits);
  const changed = threads.map((t) => ({ ...t, ...edits.get(t.id), draft: "fresh" }));
  expect(
    projectRows(changed, names, {}, {}, "", 200)
      .get("Active")!
      .map((r) => r.thread.id),
  ).toEqual(["1", "3", "2"]);
  expect({ ...changed[0], ...undo.get("1") }).toMatchObject({ draft: "fresh", order: undefined });
  expect(placement("Settled", 80)).toMatchObject({
    pinned: false,
    settledAt: 80,
    order: undefined,
    snoozedUntil: undefined,
  });
});
test("case insensitive project, draft, status, model and message search", () => {
  const threads = [
    {
      ...thread(1),
      model: "Astra",
      draft: "unpublished Übersicht",
      unread: true,
      messages: [{ role: "error" as const, text: "timeout" }],
    },
  ];
  for (const query of [
    "ubersicht",
    " ORBIT ",
    "FaILEd",
    "astra",
    "timeout",
    "unpublished",
    "item",
    "codex",
  ]) {
    expect(projectRows(threads, names, {}, {}, query, 200).get("Active")).toHaveLength(1);
  }
  expect(projectRows(threads, names, {}, {}, "missing", 200).get("Active")).toHaveLength(0);
});
test("a row says which message a search found, unless something else about the thread matched", () => {
  const threads = [thread(1), { ...thread(2), title: "Comet" }, thread(3)];
  const hit = { message: 0, excerpt: "You: a comet", spans: [], find: "comet", quality: 1 };
  const hits = new Map(["1", "2"].map((id) => [id, hit]));
  const rows = projectRows(threads, names, {}, {}, "comet", 200, hits).get("Active")!;
  expect(rows.map((row) => [row.thread.id, row.hit])).toEqual([
    ["2", undefined],
    ["1", hit],
  ]);
});
test("each thread is found by its own project's name, and a scope lists only its projects", () => {
  const threads = [thread(1), { ...thread(2), project: "/comet" }];
  const found = (query: string) =>
    projectRows(threads, names, {}, {}, query, 200)
      .get("Active")!
      .map((row) => row.thread.id);
  expect(found("comet")).toEqual(["2"]);
  expect(found("orbit")).toEqual(["1"]);
  const ids = (scope?: string[]) => inScope(threads, scope).map((item) => item.id);
  expect(ids(["/comet"])).toEqual(["2"]);
  expect(ids(["/orbit", "/comet"])).toEqual(["1", "2"]);
  expect(ids([])).toEqual(["1", "2"]);
  expect(ids()).toEqual(["1", "2"]);
});
test("the project filter toggles, searches by name, and the picker lists the current project first", () => {
  const projects = ["orbit", "comet", "Café"].map((name) => ({
    id: "/" + name,
    root: "/code/" + name,
    name,
  }));
  const ids = (list: { id: string }[]) => list.map((project) => project.id);
  expect(toggleScope(undefined, ["/orbit"])).toEqual(["/orbit"]);
  expect(toggleScope(["/orbit"], ["/comet"])).toEqual(["/orbit", "/comet"]);
  expect(toggleScope(["/orbit", "/comet"], ["/orbit"])).toEqual(["/comet"]);
  expect(ids(matchProjects(projects, " "))).toEqual(["/orbit", "/comet", "/Café"]);
  expect(ids(matchProjects(projects, " OM "))).toEqual(["/comet"]);
  // A decomposed accent, as macOS folder names carry it, matches the composed one.
  expect(ids(matchProjects(projects, "cafe\u0301"))).toEqual(["/Café"]);
  expect(ids(matchProjects(projects, "cafe"))).toEqual(["/Café"]);
  expect(ids(matchProjects(projects, "code"))).toEqual([]);
  expect(ids(matchProjects(projects, "code/c", true))).toEqual(["/comet", "/Café"]);
  expect(ids(pickerProjects(projects, "/comet"))).toEqual(["/comet", "/orbit", "/Café"]);
  expect(ids(pickerProjects(projects, "/gone"))).toEqual(ids(projects));
});
test("No project follows the pinned projects and one more unless pinned or current", () => {
  const scratch = { id: "scratch" };
  const projects = [{ id: "one", pinned: true }, { id: "two" }, { id: "three" }] as const;
  expect(newThreadNoProjectIndex(projects, scratch.id)).toBe(2);
  expect(newThreadNoProjectIndex([scratch, ...projects], scratch.id, scratch.id)).toBe(0);
  expect(newThreadNoProjectIndex([...projects, { ...scratch, pinned: true }], scratch.id)).toBe(3);
  expect(newThreadNoProjectIndex([scratch], scratch.id)).toBe(0);
});
test("New Thread starts in the one project in scope, asks among several, and Shift keeps the current one", () => {
  const projects = [{ id: "/orbit" }, { id: "/comet" }];
  const target = (input: { shift?: boolean; scope?: string[]; current?: string; only?: boolean }) =>
    newThreadProject({
      shift: !!input.shift,
      projects: input.only ? projects.slice(0, 1) : projects,
      scope: input.scope,
      current: input.current,
    });
  expect(target({ scope: ["/comet"], current: "/orbit" })).toBe("/comet");
  expect(target({ current: "/orbit" })).toBe(null);
  expect(target({ scope: ["/orbit", "/comet"], current: "/orbit" })).toBe(null);
  expect(target({ scope: ["/gone"], current: "/orbit" })).toBe(null);
  expect(target({ shift: true, scope: ["/comet"], current: "/orbit" })).toBe("/orbit");
  expect(target({ shift: true })).toBe(null);
  expect(target({ only: true })).toBe("/orbit");
  expect(target({ only: true, shift: true, current: "/gone" })).toBe("/orbit");
});
test("the terminal flag distinguishes a provider saying Stopped from user and legacy stops", () => {
  const error = { role: "error", text: "Stopped" } as const;
  const failed = finishRun({
    ...thread(1),
    unread: false,
    messages: [{ ...error, stoppedByUser: false }],
  });
  const stopped = finishRun({
    ...thread(2),
    unread: true,
    messages: [{ ...error, text: "Cancelled", stoppedByUser: true }],
  });
  const legacy = { ...thread(3), unread: true, messages: [error] };
  expect([failed.unread, stopped.unread, finishRun(legacy).unread]).toEqual([true, false, false]);
  const rows = projectRows([failed, stopped, legacy], names, {}, {}, "", 100);
  expect(rows.get("Active")!.map((row) => row.label)).toEqual(["", "", "Failed"]);
});
test("only the latest terminal result counts, and live work and read actions mask the badge", () => {
  const failure = { role: "error", text: "Provider unavailable", turnId: "a" } as const;
  const failed = finishRun({ ...thread(1), unread: false, messages: [failure] });
  const label = (item: typeof failed, status = "") =>
    projectRows([item], names, { 1: status }, { folders: true }, "", 100).get("Active")![0].label;
  expect(label(failed)).toBe("Failed");
  expect(label(failed, "Starting")).toBe("Setting up");
  expect(label(failed, "Working")).toBe("Working");
  expect(label({ ...failed, unread: false })).toBe("");
  expect(label({ ...failed, messages: [{ ...failure, limit: {} }] })).toBe("Limited");
  const next = { role: "user", text: "Retry", turnId: "b" } as const;
  const reply = {
    role: "assistant" as const,
    text: "Recovered",
    turnId: "b",
    steps: [{ id: "test", name: "Command", status: "failed" as const }],
  };
  const retry = { ...failed, unread: false, messages: [failure, next, reply] };
  expect(label(finishRun(retry))).toBe("");
  expect(label(finishRun({ ...retry, messages: [failure, next, { ...reply, finishedAt: 50 }] }))).toBe(
    "Done",
  );
});
