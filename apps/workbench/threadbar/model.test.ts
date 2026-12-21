import { expect, test } from "bun:test";
import { createThread } from "../state";
import { inverse, placement, projectRows, reorder, snoozeOptions } from "./model";

const thread = (n: number) => ({
  ...createThread("codex"),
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
  const rows = projectRows(threads, "orbit", status, {}, "", 200);
  expect(rows.get("Working")![0].label).toBe("Working");
  expect(rows.get("Pinned")!.map((r) => r.label)).toEqual(["Woke", "Setting up"]);
  expect(rows.get("Settled")![0].thread.id).toBe("3");
  expect(rows.get("Archived")![0].thread.id).toBe("4");
  expect(rows.get("Snoozed")!.map((r) => r.thread.id)).toEqual(["6", "5"]);
  expect(projectRows(threads, "orbit", status, { folders: true }, "", 200).get("Active")![0].label).toBe(
    "Working",
  );
});
test("attention returns a sleeping thread to Active and linked PRs are searchable", () => {
  const threads = [{ ...thread(1), snoozedUntil: 500, pullRequests: [{ number: 42, repository:"test/repo", title:"Test", url:"https://github.com/test/repo/pull/42", state:"open" as const, draft:false }] }];
  for (const [status, label] of [
    ["Pending approval", "Approval"],
    ["Awaiting input", "Input"],
    ["Plan ready", "Plan Ready"],
  ] as const) {
    const active = projectRows(threads, "orbit", { 1: status }, {}, "#42", 200).get("Active")!;
    expect(active.map((r) => r.label)).toEqual([label]);
  }
});
test("activity and creation order, manual reorder, clearing placement and non-destructive undo", () => {
  const threads = [thread(1), thread(2), thread(3)];
  const rows = projectRows(threads, "orbit", {}, {}, "", 200).get("Active")!;
  expect(rows.map((r) => r.thread.id)).toEqual(["3", "2", "1"]);
  expect(
    projectRows(threads, "orbit", {}, { sort: "created_at" }, "", 200)
      .get("Active")!
      .map((r) => r.thread.id),
  ).toEqual(["1", "2", "3"]);
  const edits = reorder(rows, ["1"], "Active", "3");
  const undo = inverse(threads, edits);
  const changed = threads.map((t) => ({ ...t, ...edits.get(t.id), draft: "fresh" }));
  expect(
    projectRows(changed, "orbit", {}, {}, "", 200)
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
    expect(projectRows(threads, "orbit", {}, {}, query, 200).get("Active")).toHaveLength(1);
  }
  expect(projectRows(threads, "orbit", {}, {}, "missing", 200).get("Active")).toHaveLength(0);
});
test("snooze options are future times, even on a Sunday evening", () => {
  const date = new Date(2026, 11, 20, 19);
  const items = snoozeOptions(date);
  expect(items.map(([label]) => label)).toEqual(["In 1 hour", "In 3 hours", "Tomorrow"]);
  expect(items.every(([, time]) => time > +date)).toBe(true);
});
