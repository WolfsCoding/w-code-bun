import { expect, test } from "bun:test";
import type { State, Thread } from "@w-code/contracts";
import type { PullAction, PullDetail } from "@w-code/pulls/model";
import type { PullProvider } from "@w-code/pulls/provider";
import { threadEdits } from "../threads/threadEdits";
import type { AgentTool, Caller } from "./agentServer";
import { pullLinker } from "./pullLinker";
import { pullTools } from "./pullTools";

const sha = "a".repeat(40);
const pull = (patch: Partial<PullDetail> = {}): PullDetail => ({
  repository: "northstar/orbit",
  number: 7,
  title: "Tags",
  url: "https://github.com/northstar/orbit/pull/7",
  state: "open",
  draft: false,
  additions: 1,
  deletions: 1,
  author: "maya",
  updatedAt: "2026-07-01T10:00:00Z",
  labels: [],
  review: null,
  checks: "PENDING",
  conflicts: false,
  service: "GitHub",
  viewer: "maya",
  can: ["merge", "close", "draft", "comment", "review", "edit", "labels", "reviewers"],
  merge: { methods: ["squash", "rebase"], preferred: "squash", queue: false },
  body: "Text",
  base: "main",
  head: "tags",
  sha,
  changedFiles: 1,
  requested: [],
  assignees: [],
  verdicts: ["comment"],
  events: [],
  threads: [],
  partial: false,
  runs: [
    { name: "Lint", state: "SUCCESS" },
    { name: "Test", state: "FAILURE" },
  ],
  partialChecks: false,
  ...patch,
});
const link = ({ repository, number, title, state, draft, url, head }: PullDetail) => ({
  ...{ repository, number, title, state, draft, url, head },
});
const caller = { thread: "mine", project: "p", root: "/p", access: "full-access" } as Caller;

function setup(item = pull(), refuse?: PullAction["kind"]) {
  const sent: PullAction[] = [];
  const named: [string[], boolean?][] = [];
  const reads: number[] = [];
  let thread = { id: "mine", project: "p" } as Thread;
  const service = {
    scope: { repository: "northstar/orbit" },
    async detail({ number }) {
      reads.push(number);
      if (number !== item.number) throw Error("Pull request unavailable.");
      return item;
    },
    links: async (refs) => refs.flatMap(({ number }) => (number === item.number ? link(item) : [])),
    async act(_, action) {
      if (action.kind === refuse) throw Error("Refused by GitHub.");
      sent.push(action);
      if (action.kind === "merge") item = { ...item, state: "merged" };
    },
    async logs(runs) {
      named.push([runs.map((run) => run.name)]);
      return runs.map(({ name }) => ({ name, log: "log" }));
    },
    async rerun(runs, alone) {
      named.push([runs.map((run) => run.name), alone]);
      return runs.map(({ name }) => ({ name, started: true }));
    },
  } as Partial<PullProvider> as PullProvider;
  let waiting: PromiseWithResolvers<void> | undefined;
  const edits = threadEdits({
    store: {
      read() {
        waiting?.resolve();
        return { threads: waiting ? [] : [thread] } as State;
      },
      write(state) {
        thread = state.threads[0];
      },
      open: () => [],
    },
    unsaved: () => [thread],
    reload() {},
    delivered() {},
  });
  const tools = new Map<string, AgentTool>(
    pullTools({
      pulls: async () => service,
      edits,
      read: async () => [thread],
      projects: () => [],
      rootOf: () => "/p",
      running: () => true,
    }).map((tool) => [tool.name, tool]),
  );
  return {
    reads,
    sent,
    named,
    edits,
    holdPersistence() {
      waiting = Promise.withResolvers();
      return waiting.promise;
    },
    service,
    thread: () => thread,
    async call(name: string, args: object, signal = new AbortController().signal): Promise<any> {
      const tool = tools.get(name)!;
      const checked = await tool.check?.(args as never, caller);
      return tool.run(args as never, caller, signal, checked);
    },
  };
}

test("aborting pending pull request edits preserves links and watches", async () => {
  for (const [name, args] of [
    ["link_pull_requests", { pulls: ["7"] }],
    ["unlink_pull_requests", { pulls: ["7"] }],
    ["watch_pull_request", { number: 7 }],
    ["unwatch_pull_request", { number: 7 }],
  ] as const) {
    const { call, thread, holdPersistence } = setup();
    if (name.startsWith("un")) await call("watch_pull_request", { number: 7 });
    const before = thread();
    const waiting = holdPersistence();
    const stop = new AbortController();
    const pending = call(name, args, stop.signal);
    await waiting;
    const reason = Error("Cancelled " + name);
    stop.abort(reason);
    await expect(pending).rejects.toBe(reason);
    expect(thread()).toBe(before);
  }
});

test("an update sends only what changes", async () => {
  const { call, sent } = setup();
  await call("update_pull_request", {
    ...{ number: 7, title: "Tags", body: "New", ready: true, state: "open", addLabels: ["bug"] },
  });
  expect(sent).toEqual([
    { kind: "edit", title: "Tags", body: "New", from: { title: "Tags", body: "Text" } },
    { kind: "labels", add: ["bug"], remove: [] },
  ]);
  expect(call("update_pull_request", { number: 7, title: "Tags" })).rejects.toThrow("already is");
  expect(call("update_pull_request", { number: 8, title: "x" })).rejects.toThrow("unavailable");
});

test("an update that is refused halfway says what was done", async () => {
  const { call } = setup(pull(), "close");
  expect(call("update_pull_request", { number: 7, body: "New", state: "closed" })).rejects.toThrow(
    "Done: edit. Then: Refused by GitHub.",
  );
});

test("a merge needs the reviewed commit, a method the repository has and the right to do it", async () => {
  const { call, sent, thread } = setup();
  await call("watch_pull_request", { number: 7 });
  expect(thread().watching).toHaveLength(1);
  expect(call("merge_pull_request", { number: 7, sha: "b" })).rejects.toThrow("Read it again");
  expect(call("merge_pull_request", { number: 7, sha, method: "merge" })).rejects.toThrow(
    "merges with squash or rebase",
  );
  expect(call("merge_pull_request", { number: 7, sha, auto: true })).rejects.toThrow("cannot let it");
  expect(sent).toEqual([]);
  expect(await call("merge_pull_request", { number: 7, sha })).toMatchObject({ state: "merged" });
  expect(sent).toEqual([{ kind: "merge", method: "squash", sha }]);
  // The agent knows of its own merge, so the watch does not tell it.
  expect(thread().watching).toBeUndefined();
  expect(thread().pullRequests).toMatchObject([{ number: 7, state: "merged" }]);
});

test("a merge in a stack never lands lower layers unasked", async () => {
  const layer = (number: number) => ({
    ...{ number, title: "", state: "open" as const, draft: false, head: "b" + number, sha },
  });
  const stack = { number: 3, base: "main", layers: [layer(5), layer(7), layer(9)] };
  const { call, sent } = setup(pull({ stack, can: ["mergeStack"] }));
  expect(call("merge_pull_request", { number: 7, sha })).rejects.toThrow("#5 below it");
  await call("merge_pull_request", { number: 7, sha, stack: true });
  const heads = [5, 7].map((number) => ({ number, sha }));
  expect(sent).toEqual([{ kind: "mergeStack", method: "squash", stack: 3, heads }]);
});

test("a review says only what the account may say, on the commit it read", async () => {
  const review = { number: 7, verdict: "comment", sha };
  const { call, sent } = setup();
  expect(call("review_pull_request", { ...review, verdict: "approve" })).rejects.toThrow("only comment");
  expect(call("review_pull_request", review)).rejects.toThrow("Give a body");
  expect(call("review_pull_request", { ...review, sha: "b", body: "x" })).rejects.toThrow("Read it");
  const comment = { path: "a.ts", line: 3, body: "Why?" };
  await call("review_pull_request", { ...review, comments: [comment, { ...comment, side: "old" }] });
  expect(sent).toEqual([
    {
      ...{ kind: "review", sha, verdict: "comment", body: "" },
      comments: [
        { ...comment, side: "right" },
        { ...comment, side: "left" },
      ],
    },
  ]);
});

test("a response goes to one conversation or to the pull request", async () => {
  const thread = {
    ...{ id: "T1", path: "a.ts", side: "right" as const, resolved: false, outdated: false },
    ...{ canReply: true, canResolve: true, comments: [], partial: false },
  };
  const { call, sent } = setup(pull({ threads: [thread] }));
  await call("respond_to_pull_request", { number: 7, thread: "T1", body: "Done", resolved: true });
  await call("respond_to_pull_request", { number: 7, body: "Thanks" });
  expect(sent).toEqual([
    { kind: "reply", thread: "T1", body: "Done" },
    { kind: "resolve", thread: "T1", resolved: true },
    { kind: "comment", body: "Thanks" },
  ]);
  expect(call("respond_to_pull_request", { number: 7, thread: "T2", body: "x" })).rejects.toThrow(
    "Unknown review thread",
  );
  expect(call("respond_to_pull_request", { number: 7, resolved: true })).rejects.toThrow("Give the");
});

test("a write reads the pull request once, and again only when that shows something new", async () => {
  const { call, reads } = setup();
  await call("respond_to_pull_request", { number: 7, body: "Thanks" });
  expect(reads.splice(0)).toEqual([7]);
  await call("rerun_checks", { number: 7 });
  expect(reads.splice(0)).toEqual([7]);
  await call("merge_pull_request", { number: 7, sha });
  expect(reads).toEqual([7, 7]);
});

test("logs and reruns take the failed checks, or one by its name", async () => {
  const { call, named } = setup();
  await call("read_check_logs", { number: 7 });
  await call("rerun_checks", { number: 7 });
  await call("rerun_checks", { number: 7, check: "lint" });
  expect(named).toEqual([[["Test"]], [["Test"], false], [["Lint"], true]]);
  expect(call("read_check_logs", { number: 7, check: "Deploy" })).rejects.toThrow("Lint, Test");
});

test("links come and go by number or address, and what cannot be read is named", async () => {
  const { call, thread } = setup();
  const pulls = ["#7", "https://github.com/northstar/orbit/pull/7", "8", "what"];
  const { linked, failed } = await call("link_pull_requests", { pulls });
  expect(linked).toHaveLength(2);
  expect(failed.map((item: { pull: string }) => item.pull)).toEqual(["8", "what"]);
  expect(thread().pullRequests).toEqual([link(pull())]);
  await call("watch_pull_request", { number: 7 });
  await call("unlink_pull_requests", { pulls: ["7"] });
  expect(thread().pullRequests).toEqual([]);
  expect(thread().watching).toBeUndefined();
});

test("a watch says when there is nothing left to wait for", async () => {
  const { call, thread } = setup();
  const watch = await call("watch_pull_request", { number: 7 });
  expect(watch).toMatchObject({ failedAlready: ["Test"], next: expect.stringContaining("now") });
  expect(await call("unwatch_pull_request", { number: 7 })).toContain("Stopped watching");
  expect(await call("unwatch_pull_request", { number: 7 })).toContain("was not watched");
  expect(thread().pullRequests).toHaveLength(1);
  const ended = setup(pull({ state: "merged" }));
  expect(await ended.call("watch_pull_request", { number: 7 })).toContain("already merged");
  expect(ended.thread().watching).toBeUndefined();
});

test("a pull request opened from a shell is linked once its command ends", async () => {
  const { edits, service, thread } = setup();
  const saved = Promise.withResolvers<void>();
  const link = pullLinker(async () => service, {
    ...edits,
    async edit(...args) {
      const result = await edits.edit(...args);
      saved.resolve();
      return result;
    },
  });
  const step = { id: "s", name: "Bash", detail: "gh pr create --fill" };
  const output = "https://github.com/northstar/orbit/pull/7";
  link("mine", "/p", { ...step, status: "running", output });
  expect(thread().pullRequests).toBeUndefined();
  link("mine", "/p", { ...step, status: "completed", output }, { ...step, status: "running" });
  await saved.promise;
  expect(thread().pullRequests).toMatchObject([{ number: 7, title: "Tags" }]);
});
