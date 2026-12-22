import { expect, test } from "bun:test";
import type { Project, Thread, UsageRecord } from "../../../packages/protocol";
import { createThread } from "../state";
import { allowance, entries, ring, scale, summarize, tokenTypes, type Entry } from "./model";

const projects: Project[] = [
  { id: "/orbit", root: "/orbit", name: "orbit" },
  { id: "/comet", root: "/comet", name: "comet" },
];
const thread = (id: string, project: string, patch: Partial<Thread> = {}): Thread => ({
  ...createThread("codex", { project }),
  id,
  title: "Thread " + id,
  ...patch,
});
const threads = [
  thread("a", "/orbit"),
  thread("b", "/comet", { provider: "claude" }),
  thread("c", "/comet"),
];
// Wednesday afternoon, local time.
const now = new Date(2026, 11, 23, 15, 30).getTime();
const at = (day: number, hour = 12) => new Date(2026, 11, day, hour).getTime();
const record = (patch: Partial<UsageRecord>): UsageRecord => ({
  thread: "a",
  turn: crypto.randomUUID(),
  provider: "codex",
  model: "gpt-test",
  time: now,
  input: 100,
  output: 10,
  ...patch,
});
const ledger = [
  record({ time: at(23, 14), input: 1000, output: 200, cachedInput: 700, reasoning: 50 }),
  record({ time: at(22), thread: "b", provider: "claude", model: "opus", input: 400, output: 100 }),
  record({
    time: at(22),
    thread: "b",
    provider: "claude",
    model: "opus",
    input: 40,
    output: 10,
    cacheWrite: 5,
  }),
  record({ time: at(10), thread: "c", model: "", input: 30, output: 3 }),
  record({ time: at(20), thread: "gone", input: 7, output: 3 }),
];
const view = (range: Parameters<typeof summarize>[1]["range"], patch = {}) =>
  summarize(ledger, { range, now, threads, projects, ...patch });

test("a week totals every project, provider and model, newest day last", () => {
  const week = view("7");
  expect(week.resolution).toBe("day");
  expect(week.buckets.map((bucket) => new Date(bucket.start).getDate())).toEqual([
    17, 18, 19, 20, 21, 22, 23,
  ]);
  expect(week.buckets.map((bucket) => bucket.total)).toEqual([0, 0, 0, 10, 0, 550, 1200]);
  expect(week.buckets[5].byProvider).toEqual({ codex: 0, claude: 550 });
  expect(week.totals).toEqual({
    total: 1760,
    input: 1447,
    cachedInput: 700,
    cacheWrite: 5,
    output: 313,
    reasoning: 50,
    turns: 4,
    texts: 0,
  });
  expect(week.providers.map((p) => [p.provider, p.total, p.turns])).toEqual([
    ["codex", 1210, 2],
    ["claude", 550, 2],
  ]);
  expect(week.models.map((m) => [m.provider, m.model, m.total])).toEqual([
    ["codex", "gpt-test", 1210],
    ["claude", "opus", 550],
  ]);
  // The turn of the 10th is outside the week. A deleted thread's turn still counts, last.
  expect(week.projects).toEqual([
    {
      id: "/orbit",
      name: "orbit",
      total: 1200,
      turns: 1,
      threads: [{ id: "a", title: "Thread a", provider: "codex", total: 1200, turns: 1 }],
    },
    {
      id: "/comet",
      name: "comet",
      total: 550,
      turns: 2,
      threads: [{ id: "b", title: "Thread b", provider: "claude", total: 550, turns: 2 }],
    },
    { name: "Deleted threads and removed projects", total: 10, turns: 1, threads: [] },
  ]);
});

test("the range and the filters change what is counted", () => {
  const day = view("1");
  expect(day.resolution).toBe("hour");
  expect(day.buckets).toHaveLength(24);
  expect(new Date(day.buckets[0].start).getHours()).toBe(16);
  expect(day.buckets.at(-1)!.start).toBe(at(23, 15));
  expect(day.buckets.at(-2)!.total).toBe(1200);
  // Noon of the day before is more than 24 hours back.
  expect(day.totals.total).toBe(1200);
  expect(view("30").totals.total).toBe(1793);
  expect(view("30", { project: "/comet" }).totals.total).toBe(583);
  expect(view("30", { provider: "claude" }).projects.map((p) => p.name)).toEqual(["comet"]);
  expect(view("30", { project: "/comet", provider: "codex" }).models).toMatchObject([
    { model: "", total: 33 },
  ]);
  const all = view("all");
  expect(all.buckets[0].start).toBe(at(10, 0));
  expect(all.buckets).toHaveLength(14);
  expect(all.totals.total).toBe(1793);
});

test("saved messages count where the host has no record, once, and without a date in All time only", () => {
  const usage = { input: 5, output: 5 };
  const old = thread("old", "/orbit", {
    messages: [
      { role: "user", text: "hi" },
      { role: "assistant", text: "undated", usage },
      { role: "assistant", text: "dated", usage, turnId: "t-old", createdAt: at(1), finishedAt: at(21) },
      { role: "assistant", text: "recorded", usage: { input: 1, output: 1 }, turnId: "t-known" },
      { role: "error", text: "no usage" },
    ],
  });
  const fork = thread("fork", "/comet", {
    parent: "old",
    provider: "claude",
    messages: [
      ...old.messages,
      {
        role: "assistant",
        text: "own",
        usage: { ...usage, model: "opus" },
        turnId: "t-fork",
        finishedAt: at(22),
      },
    ],
  });
  const known = record({ thread: "old", turn: "t-known", time: at(23), input: 50, output: 50 });
  // The fork is listed first, as a newer thread is.
  const merged = entries([known], [fork, old]);
  expect(merged.map((e) => [e.thread, e.time, e.input + e.output, e.model])).toEqual([
    ["old", at(23), 100, "gpt-test"],
    ["old", undefined, 10, ""],
    ["old", at(21), 10, ""],
    ["fork", at(22), 10, "opus"],
  ]);
  const options = { now, threads: [fork, old], projects };
  const week = summarize(merged, { ...options, range: "7" });
  expect(week.totals.total).toBe(120);
  expect(week.undated).toBe(10);
  const all = summarize(merged, { ...options, range: "all" });
  expect(all.totals.total).toBe(130);
  expect(all.undated).toBe(10);
  expect(all.buckets.reduce((sum, bucket) => sum + bucket.total, 0)).toBe(120);
  expect(all.projects[0].threads).toMatchObject([{ id: "old", total: 120, turns: 3 }]);
});

test("an archived project's usage stays under its name", () => {
  const archived: Project[] = [projects[0], { ...projects[1], archived: true }];
  expect(view("7", { projects: archived }).projects).toMatchObject([
    { id: "/orbit", total: 1200 },
    { id: "/comet", name: "comet (archived)", archived: true, total: 550, threads: [{ id: "b" }] },
    { name: "Deleted threads and removed projects", total: 10 },
  ]);
});

test("a Claude turn saved without its cached input is pointed out where it counts", () => {
  const old = record({ thread: "b", provider: "claude", model: "", time: at(12) });
  const options = { now, threads, projects };
  expect(summarize([...ledger, old], { ...options, range: "30" }).uncached).toBeTrue();
  expect(summarize([...ledger, old], { ...options, range: "7" }).uncached).toBeFalse();
  // A Codex turn without a model was counted whole.
  expect(view("30").uncached).toBeFalse();
});

test("token types split input by cache and output by reasoning", () => {
  const { totals } = view("7");
  expect(tokenTypes(totals)).toEqual([
    { label: "Input", value: 742 },
    { label: "Cache read", value: 700 },
    { label: "Cache write", value: 5 },
    { label: "Thinking", value: 50 },
    { label: "Other output", value: 263 },
  ]);
  const plain: Entry[] = [{ thread: "a", provider: "codex", model: "", input: 3, output: 2, time: now }];
  expect(tokenTypes(summarize(plain, { range: "7", now, threads, projects }).totals).at(-1)).toEqual({
    label: "Output",
    value: 2,
  });
});

test("the axis covers the peak in round steps", () => {
  expect(scale(0)).toEqual({ max: 0, ticks: [0] });
  expect(scale(3)).toEqual({ max: 3, ticks: [0, 1, 2, 3] });
  expect(scale(1200)).toEqual({ max: 1500, ticks: [0, 500, 1000, 1500] });
  expect(scale(38)).toEqual({ max: 40, ticks: [0, 10, 20, 30, 40] });
});

test("an allowance says what is left and when it resets", () => {
  const minute = 60000;
  expect(
    allowance({ label: "5-hour", usedPercent: 41.4, minutes: 300, resetsAt: now + 150 * minute }, now),
  ).toEqual({
    left: 59,
    resets: "resets in 2h 30m",
    timeLeft: 50,
  });
  expect(
    allowance(
      { label: "Weekly", usedPercent: 100, resetsAt: now + 3 * 1440 * minute + 61 * minute },
      now,
    ),
  ).toEqual({
    left: 0,
    resets: "resets in 3d 1h",
  });
  expect(
    allowance({ label: "Weekly", usedPercent: 5, minutes: 10080, resetsAt: now + 20000 }, now).resets,
  ).toBe("resets in 1m");
  expect(allowance({ label: "Weekly", usedPercent: 5, resetsAt: now - 5 }, now).resets).toBe(
    "resets now",
  );
  expect(allowance({ label: "Monthly", usedPercent: 5 }, now)).toEqual({ left: 95 });
});

test("the ring shows the window closest to its limit, and nothing without one", () => {
  expect(ring()).toEqual({ label: "Usage" });
  expect(ring([])).toEqual({ label: "Usage" });
  expect(ring([{ provider: "claude", checkedAt: now, error: "Not signed in." }])).toEqual({
    label: "Usage",
  });
  expect(
    ring([
      {
        provider: "codex",
        checkedAt: now,
        windows: [
          { label: "5-hour", usedPercent: 38 },
          { label: "Weekly", usedPercent: 12 },
        ],
      },
      { provider: "claude", checkedAt: now, error: "Not signed in." },
    ]),
  ).toEqual({ label: "Usage · Codex 5-hour 38% used", percent: 38 });
  expect(
    ring([
      { provider: "codex", checkedAt: now, windows: [{ label: "Weekly", usedPercent: 40 }] },
      {
        provider: "claude",
        checkedAt: now,
        windows: [
          { label: "5-hour", usedPercent: 3 },
          { label: "Weekly", usedPercent: 61.6 },
        ],
      },
    ]),
  ).toEqual({ label: "Usage · Claude weekly 62% used", percent: 61.6 });
  // Nothing used is a value too, not an unknown one.
  expect(
    ring([{ provider: "claude", checkedAt: now, windows: [{ label: "Weekly", usedPercent: 0 }] }]),
  ).toEqual({ label: "Usage · Claude weekly 0% used", percent: 0 });
});

test("titles and commit messages count their tokens, but as no turn of any thread", () => {
  const before = view("7");
  const text = (kind: "title" | "commit", input: number) =>
    record({ thread: "a", turn: kind + input, kind, model: "small", time: at(23), input, output: 1 });
  const all = [...ledger, text("title", 9), text("commit", 99), text("title", 19)];
  const week = summarize(all, { range: "7", now, threads, projects });
  expect(week.totals).toMatchObject({
    total: before.totals.total + 130,
    turns: before.totals.turns,
    texts: 3,
  });
  expect(week.projects).toEqual(before.projects);
  expect(week.texts).toEqual([
    { kind: "commit", total: 100, count: 1 },
    { kind: "title", total: 30, count: 2 },
  ]);
  expect(week.models.find((row) => row.model === "small")).toMatchObject({ turns: 0, texts: 3 });
});
