import { expect, test } from "bun:test";
import type { State, Thread } from "@w-code/contracts";
import { createThread } from "../app/state";
import { finishedPulls, settleInactive } from "./autoSettle";
import { placement } from "./model";

const day = 86_400_000;
const now = 100 * day;
const link = (state: "open" | "closed" | "merged") => ({
  repository: "test/repo",
  number: 1,
  title: "Test",
  url: "https://github.com/test/repo/pull/1",
  state,
  draft: false,
});
const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  ...createThread("codex", { project: "/orbit" }),
  id,
  updated: now - 8 * day,
  messages: [{ role: "user", text: "Hello" }],
  ...patch,
});
const stateOf = (threads: Thread[]) => ({ current: "open", threads }) as State;
const settled = (state: State) => state.threads.filter((t) => t.settled).map((t) => t.id);
const week = { days: 7, keepPulls: false };

test("inactivity settles only quiet threads nobody is using", () => {
  const threads = [
    thread("open"),
    thread("quiet"),
    thread("recent", { updated: now - 6 * day }),
    thread("pinned", { pinned: true }),
    thread("asleep", { snoozedUntil: now + day }),
    thread("kept", { neverAutoSettle: true }),
    thread("running"),
    thread("empty", { messages: [] }),
    thread("drafted", { draft: "Next" }),
    thread("queued", { queue: [{ id: "q", text: "Next" }] }),
    thread("pull", { pullRequests: [link("open")] }),
  ];
  const run = { running: "Working…" };
  expect(settled(settleInactive(stateOf(threads), run, week, now))).toEqual(["quiet", "pull"]);
  expect(settled(settleInactive(stateOf(threads), run, { ...week, keepPulls: true }, now))).toEqual([
    "quiet",
  ]);
  const recent = stateOf([threads[2]]);
  expect(settleInactive(recent, {}, week, now)).toBe(recent);
});

test("a thread reopened after settling stays open until it is used again", () => {
  const byHand = thread("a", { settled: true });
  const once = settleInactive(stateOf([byHand, thread("b")]), {}, week, now);
  const reopened = stateOf(once.threads.map((t) => ({ ...t, ...placement("Active", now) })));
  expect(settled(settleInactive(reopened, {}, week, now + 30 * day))).toEqual([]);
  const used = stateOf(reopened.threads.map((t) => ({ ...t, updated: now })));
  expect(settled(settleInactive(used, {}, week, now + 7 * day))).toEqual(["a", "b"]);
});

test("a thread woken from a snooze stays open until it is used again", () => {
  const asleep = stateOf([thread("a", { snoozedUntil: now + day })]);
  const woken = stateOf(
    settleInactive(asleep, {}, week, now).threads.map((t) => ({ ...t, snoozedUntil: undefined })),
  );
  expect(settled(settleInactive(woken, {}, week, now + 2 * day))).toEqual([]);
  const used = stateOf(woken.threads.map((t) => ({ ...t, updated: now + 2 * day })));
  expect(settled(settleInactive(used, {}, week, now + 9 * day))).toEqual(["a"]);
});

test("a thread is finished once, when its last open pull request closes and it is idle", () => {
  const open = new Map();
  const two = (state: "open" | "merged") => [
    thread("a", { pullRequests: [link("merged"), { ...link(state), number: 2 }] }),
  ];
  expect(finishedPulls([thread("old", { pullRequests: [link("merged")] })], {}, open)).toEqual([]);
  expect(finishedPulls(two("open"), {}, open)).toEqual([]);
  expect(finishedPulls(two("merged"), { a: "Working…" }, open)).toEqual([]);
  expect(finishedPulls(two("merged"), {}, open)).toEqual(["a"]);
  expect(finishedPulls(two("merged"), {}, open)).toEqual([]);
  finishedPulls(two("open"), {}, open);
  expect(finishedPulls([thread("a")], {}, open)).toEqual([]);
});

test("a thread that watches a pull request settles only once the watch is over", () => {
  const open = new Map();
  const at = (state: "open" | "merged", watching?: Thread["watching"]) => [
    thread("a", { pullRequests: [link(state)], watching }),
  ];
  const watch: Thread["watching"] = [];
  expect(settled(settleInactive(stateOf(at("open", watch)), {}, week, now))).toEqual([]);
  finishedPulls(at("open", watch), {}, open);
  expect(finishedPulls(at("merged", watch), {}, open)).toEqual([]);
  expect(finishedPulls(at("merged"), {}, open)).toEqual(["a"]);
});

test("a thread that is never to settle by itself stays when its pull request closes", () => {
  const open = new Map();
  const at = (state: "open" | "merged") => [
    thread("a", { pullRequests: [link(state)], neverAutoSettle: true }),
  ];
  finishedPulls(at("open"), {}, open);
  expect(finishedPulls(at("merged"), {}, open)).toEqual([]);
});

test("each project has its own inactivity rule and closing still settles with merge off", () => {
  const a = thread("a", { project: "A" });
  const b = thread("b", { project: "B" });
  expect(
    settled(settleInactive(stateOf([a, b]), {}, (p) => (p === "A" ? week : undefined), now)),
  ).toEqual(["a"]);
  for (const state of ["closed", "merged"] as const) {
    const open = new Map();
    finishedPulls(
      [a, b].map((t) => ({ ...t, pullRequests: [link("open")] })),
      {},
      open,
    );
    const done = [a, b].map((t) => ({ ...t, pullRequests: [link(state)] }));
    expect(finishedPulls(done, {}, open, (p) => p === "A")).toEqual(
      state === "merged" ? ["a"] : ["a", "b"],
    );
  }
});

test("an older closed pull request does not override the merge preference", () => {
  const open = new Map();
  const pulls = (state: "open" | "merged") => [
    thread("a", { pullRequests: [link("closed"), { ...link(state), number: 2 }] }),
  ];
  finishedPulls(pulls("open"), {}, open);
  expect(finishedPulls(pulls("merged"), {}, open, () => false)).toEqual([]);
});
