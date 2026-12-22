import { expect, test } from "bun:test";
import { createThread } from "../state";
import {
  finishRun,
  inScope,
  inverse,
  placement,
  projectRows,
  reorder,
  snoozeOptions,
} from "./model";

const names = { "/orbit": "orbit", "/comet": "comet" };
const thread = (n: number) => ({
  ...createThread("codex", { project: "/orbit" }),
  id: String(n),
  title: "Item " + n,
  updated: n,
  createdAt: 100 - n,
});
test("working, pinned, settled, archived and snoozed placement and wake times", () => {
  const threads = [
    thread(1),
    { ...thread(2), pinned: true },
    { ...thread(3), settled: true },
    { ...thread(4), archivedAt: 90 },
    { ...thread(5), snoozedUntil: 501 },
    { ...thread(6), snoozedUntil: 451 },
    { ...thread(7), snoozedUntil: 100, pinned: true },
  ];
  const status = { 1: "Working…", 2: "Starting…" };
  const rows = projectRows(threads, names, status, {}, "", 200);
  expect(rows.get("Working")![0].label).toBe("Working");
  expect(rows.get("Pinned")!.map((r) => r.label)).toEqual(["Woke", "Setting up"]);
  expect(rows.get("Settled")![0].thread.id).toBe("3");
  expect(rows.get("Archived")![0].thread.id).toBe("4");
  expect(rows.get("Snoozed")!.map((r) => r.thread.id)).toEqual(["6", "5"]);
  expect(projectRows(threads, names, status, { folders: true }, "", 200).get("Active")![0].label).toBe(
    "Working",
  );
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
    ["Plan ready", "Plan Ready"],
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
      draft: "unpublished",
      unread: true,
      messages: [{ role: "error" as const, text: "timeout" }],
    },
  ];
  for (const query of [" ORBIT ", "FaILEd", "astra", "timeout", "unpublished", "item", "codex"]) {
    expect(projectRows(threads, names, {}, {}, query, 200).get("Active")).toHaveLength(1);
  }
  expect(projectRows(threads, names, {}, {}, "missing", 200).get("Active")).toHaveLength(0);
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
test("snooze options are future times, even on a Sunday evening", () => {
  const date = new Date(2026, 11, 20, 19);
  const items = snoozeOptions(date);
  expect(items.map(([label]) => label)).toEqual(["In 1 hour", "In 3 hours", "Tomorrow"]);
  expect(items.every(([, time]) => time > +date)).toBe(true);
});
