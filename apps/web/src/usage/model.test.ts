import { expect, test } from "bun:test";
import type { LoggedUsage, Project, Thread, UsageRecord } from "@w-code/contracts";
import { createThread } from "../app/state";
import {
  allowance,
  costTypes,
  mapped,
  entries,
  formatPercent,
  formatTokens,
  modelLimit,
  scale,
  summarize,
  tokenTypes,
  type Entry,
} from "./model";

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
  expect(week.buckets[5].byProvider).toMatchObject({ codex: { total: 0 }, claude: { total: 550 } });
  expect(week.totals).toMatchObject({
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
  expect(week.projects).toMatchObject([
    {
      id: "/orbit",
      name: "orbit",
      total: 1200,
      threads: [{ id: "a", title: "Thread a", provider: "codex", total: 1200 }],
    },
    {
      id: "/comet",
      name: "comet",
      total: 550,
      threads: [{ id: "b", title: "Thread b", provider: "claude", total: 550 }],
    },
    { name: "Deleted threads and removed projects", total: 10, threads: [] },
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
  expect(all.projects[0].threads).toMatchObject([{ id: "old", total: 120 }]);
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
    allowance({ label: "Session", usedPercent: 41.4, minutes: 300, resetsAt: now + 150 * minute }, now),
  ).toEqual({
    left: 59,
    refill: "2h 30m",
    timeLeft: 50,
    pace: "under",
  });
  expect(
    allowance(
      { label: "Weekly", usedPercent: 100, resetsAt: now + 3 * 1440 * minute + 61 * minute },
      now,
    ),
  ).toEqual({
    left: 0,
    refill: "3d 1h",
  });
  expect(
    allowance({ label: "Weekly", usedPercent: 5, minutes: 10080, resetsAt: now + 20000 }, now).refill,
  ).toBe("1m");
  expect(allowance({ label: "Weekly", usedPercent: 5, resetsAt: now - 5 }, now).refill).toBeUndefined();
  expect(allowance({ label: "Monthly", usedPercent: 5 }, now)).toEqual({ left: 95 });
});

test("the ring shows the model's own limit, else the week, else the session", () => {
  const session = { label: "Session", usedPercent: 38, minutes: 300 };
  const weekly = { label: "Weekly", usedPercent: 61.6, minutes: 10080 };
  const fable = { label: "Fable", usedPercent: 12, minutes: 10080 };
  const claude = [session, weekly, fable];
  expect(modelLimit(claude, ["claude-fable-5-2", "Fable 5.2"])).toEqual({
    percent: 12,
    label: "Fable 12% used, weekly 62% used, session 38% used",
  });
  expect(modelLimit(claude, ["claude-opus-5-6", "Opus 5.6"])).toEqual({
    percent: 61.6,
    label: "Weekly 62% used, session 38% used",
  });
  expect(modelLimit([session, fable], ["claude-opus-5-6", ""])).toEqual({
    percent: 38,
    label: "Session 38% used",
  });
  expect(modelLimit([fable], ["claude-opus-5-6", ""])).toBeUndefined();
  expect(modelLimit([], ["", ""])).toBeUndefined();
});

test("the ring reads the windows Codex and Antigravity keep for some models", () => {
  const spark = [
    { label: "Session", usedPercent: 1, minutes: 300 },
    { label: "Weekly", usedPercent: 2, minutes: 10080 },
    { label: "Session · GPT-5.3-Codex-Spark", usedPercent: 3, minutes: 300 },
    { label: "Weekly · GPT-5.3-Codex-Spark", usedPercent: 4, minutes: 10080 },
  ];
  expect(modelLimit(spark, ["gpt-5.3-codex-spark", ""])?.label).toBe(
    "Weekly · GPT-5.3-Codex-Spark 4% used, session · GPT-5.3-Codex-Spark 3% used",
  );
  expect(modelLimit(spark, ["gpt-6.3-astra", ""])?.label).toBe("Weekly 2% used, session 1% used");
  const antigravity = [
    { label: "Weekly", usedPercent: 5, minutes: 10080 },
    { label: "Weekly · Claude and GPT", usedPercent: 6, minutes: 10080 },
  ];
  expect(modelLimit(antigravity, ["", "Claude Sonnet 5.6"])?.percent).toBe(6);
  expect(modelLimit(antigravity, ["", "Gemini 4 Pro"])?.percent).toBe(5);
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
    { kind: "commit", total: 100, cost: 0, unpriced: 100, count: 1 },
    { kind: "title", total: 30, cost: 0, unpriced: 30, count: 2 },
  ]);
  expect(week.models.find((row) => row.model === "small")).toMatchObject({ turns: 0, texts: 3 });
});

test("costs follow the list prices, and a model without one is counted as unpriced", () => {
  const prices = {
    "gpt-test": { input: 1, output: 10, cacheRead: 0.1, cacheWrite: 1 },
    opus: { input: 2, output: 20, cacheRead: 0.2, cacheWrite: 3 },
  };
  const month = view("30", { prices, metric: "cost" });
  // 1000 in, 700 of it cached, and 200 out. Then the deleted thread's 7 in and 3 out.
  expect(month.providers.find((row) => row.provider === "codex")).toMatchObject({
    cost: 300 + 70 + 2000 + 7 + 30,
    saved: 700 - 70,
    unpriced: 33,
  });
  // 440 in, 5 of it written to the cache, and 110 out.
  expect(month.models.map((row) => [row.model, row.cost])).toEqual([
    ["opus", 870 + 15 + 2200],
    ["gpt-test", 2407],
    ["", 0],
  ]);
  expect(month.totals.cost).toBeCloseTo(3085 + 2407);
  expect(costTypes(month.totals).reduce((sum, type) => sum + type.value, 0)).toBeCloseTo(
    month.totals.cost,
  );
  expect(month.buckets.reduce((sum, bucket) => sum + bucket.cost, 0)).toBeCloseTo(month.totals.cost);
  expect(month.projects.map((row) => row.name)).toEqual([
    "comet",
    "orbit",
    "Deleted threads and removed projects",
  ]);
  expect(view("30", { prices }).models[0].model).toBe("gpt-test");
});

test("hidden models are left out by their own ID before the rest is mapped", () => {
  const all = [
    record({ model: "preview", input: 1, output: 0 }),
    record({ model: "drift", input: 2, output: 0 }),
    record({ model: "opus", input: 4, output: 0 }),
  ];
  const prices = { preview: { as: "opus" }, drift: { as: "opus" } };
  const inputs = (hidden: string[]) =>
    mapped(all, { hidden, prices }).map((entry) => [entry.model, entry.input]);
  expect(inputs(["drift"])).toEqual([
    ["opus", 1],
    ["opus", 4],
  ]);
  // Hiding the model others count as does not hide them.
  expect(inputs(["opus"])).toEqual([
    ["opus", 1],
    ["opus", 2],
  ]);
});

test("an allowance names its pace once it is five points off an even one", () => {
  const pace = (usedPercent: number) =>
    allowance({ label: "Session", usedPercent, minutes: 300, resetsAt: now + 150 * 60000 }, now).pace;
  expect([40, 45, 55, 60].map(pace)).toEqual(["under", "on", "on", "ahead"]);
});

test("figures are short but never round a part to nothing or to all", () => {
  expect([0, 999, 8500, 12345, 999_999, 1_250_000_000].map(formatTokens)).toEqual([
    "0",
    "999",
    "8.50K",
    "12.3K",
    "1M",
    "1.25B",
  ]);
  expect([0, 0.0004, 0.294, 0.9999, 1].map(formatPercent)).toEqual([
    "0.0%",
    "<0.1%",
    "29.4%",
    ">99.9%",
    "100.0%",
  ]);
});

test("sessions outside the app count in the project they ran in, but as no turn or thread", () => {
  const logged: LoggedUsage = {
    sessions: [
      { id: "s1", provider: "claude", folder: "/orbit/src" },
      { id: "s2", provider: "codex", folder: "/orbital" },
      { id: "s3", provider: "codex", folder: "/trees/feature" },
      { id: "old", provider: "codex", folder: "/orbit" },
    ],
    rows: [
      { session: 0, model: "opus", time: at(22), input: 70, output: 7 },
      { session: 0, model: "opus", time: at(21), input: 700, output: 70 },
      { session: 1, model: "gpt-test", time: at(22), input: 5, output: 0 },
      { session: 2, model: "gpt-test", time: at(22), input: 3, output: 0 },
      // A turn the user stopped. Its thread is known.
      { session: 2, model: "gpt-test", time: at(22), input: 40, output: 0, thread: "a" },
      // Used before and after the only message that an early build saved without a record.
      { session: 3, model: "gpt-test", time: at(19), input: 900, output: 0 },
      { session: 3, model: "gpt-test", time: at(21), input: 11, output: 0 },
    ],
  };
  const saved = [
    thread("a", "/orbit"),
    thread("b", "/comet", { worktree: "/trees/feature" }),
    thread("c", "/orbit", {
      sessionId: "old",
      messages: [{ role: "assistant", text: "", finishedAt: at(20), usage: { input: 900, output: 90 } }],
    }),
  ];
  const week = summarize(entries([], saved, logged), { range: "7", now, threads: saved, projects });
  expect(week.totals).toMatchObject({ total: 847 + 5 + 3 + 40 + 990 + 11, turns: 1 });
  expect(week.sessions).toBe(4);
  expect(week.providers.map(({ provider, sessions }) => [provider, sessions])).toEqual([
    ["codex", 3],
    ["claude", 1],
  ]);
  expect(
    week.projects.map(({ id, name, total, threads }) => [
      id,
      name,
      total,
      threads.map((row) => [row.title, row.total]),
    ]),
  ).toEqual([
    [
      "/orbit",
      "orbit",
      1888,
      [
        ["Thread c", 990],
        ["Outside W Code", 847],
        ["Thread a", 40],
        ["Outside W Code", 11],
      ],
    ],
    ["/comet", "comet", 3, [["Outside W Code", 3]]],
    [undefined, "Outside W Code, in other folders", 5, [["Outside W Code", 5]]],
  ]);
});
