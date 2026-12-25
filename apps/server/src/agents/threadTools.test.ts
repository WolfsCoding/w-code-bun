import { expect, test } from "bun:test";
import { snoozeForever } from "@w-code/preferences/snooze";
import type { Project, State, Thread } from "@w-code/contracts";
import { threadEdits } from "../threads/threadEdits";
import type { AgentTool, Caller } from "./agentServer";
import { threadTools } from "./threadTools";

const thread = (id: string, patch: Partial<Thread> = {}): Thread => ({
  ...{ id, project: "p", title: id, provider: "claude", model: "opus", access: "auto", draft: "" },
  ...{ messages: [], tabs: [], active: "", pinned: false, settled: false, updated: 1 },
  ...patch,
});
const caller = {
  ...{ thread: "mine", turn: "1", project: "p", root: "/p", provider: "claude" },
  ...{ access: "auto", delegate: false },
} as Caller;
const answered = (turnId: string, text = "Done"): Thread["messages"] => [
  { role: "user", turnId, text: "Go" },
  { role: "assistant", turnId, text, finishedAt: 5 },
];

function setup(...threads: Thread[]) {
  let state = { threads: [thread("mine", { sessionId: "s" }), ...threads] } as State;
  const running = new Set(["mine"]);
  const started: [string, string | undefined, string][] = [];
  const cancelled: string[] = [];
  const edits = threadEdits({
    store: { read: () => state, write: (next) => void (state = next), open: () => [] },
    reload() {},
    unsaved: () => [],
    delivered() {},
  });
  const changed = Promise.withResolvers<void>();
  const tools = new Map<string, AgentTool>(
    threadTools({
      edits,
      read: async () => state.threads,
      projects: () => [{ id: "p", root: "/p", name: "P" }] as Project[],
      rootOf: (item) => item.worktree ?? "/" + item.project,
      running: (id) => running.has(id),
      providers: async () => ({ claude: true, codex: true }),
      models: async (provider) =>
        provider === "codex"
          ? [{ id: "gpt", name: "GPT", efforts: [{ id: "high", name: "High" }] }]
          : [{ id: "opus", name: "Opus" }],
      cancel(id) {
        cancelled.push(id);
        finish(id, "x", "stopped");
      },
      createWorktree: async (root, branch) => root + "/trees/" + branch,
      async start(item, prompt) {
        started.push([item.id, item.worktree, prompt]);
        changed.resolve();
      },
    }).map((tool) => [tool.name, tool]),
  );
  const find = (id: string) => state.threads.find((item) => item.id === id)!;
  function save(id: string, patch: Partial<Thread>) {
    const threads = state.threads.map((item) => (item.id === id ? { ...item, ...patch } : item));
    state = { ...state, threads };
    edits.persisted();
  }
  function finish(id: string, turn: string, outcome: "completed" | "failed" | "stopped") {
    running.delete(id);
    edits.ended(id, { turn, outcome });
  }
  return {
    find,
    save,
    finish,
    running,
    started,
    cancelled,
    /** Resolves once the agent's follow-up started. */
    followed: changed.promise,
    tools,
    async call(name: string, args: object, from = caller): Promise<any> {
      const tool = tools.get(name)!;
      await tool.check?.(args as never, from);
      return tool.run(args as never, from, new AbortController().signal);
    },
  };
}
/** Lets promises that are already settled run their course. */
const settled = () => new Promise((resolve) => setImmediate(resolve));

test("no tool reaches a thread that may do more, and none is offered to a delegate", async () => {
  const { call, tools, find } = setup(thread("wide", { access: "full-access" }));
  for (const [name, args] of [
    ["rename_thread", { title: "x" }],
    ["organize_thread", { action: "pin" }],
    ["set_thread_model", { model: "opus" }],
    ["stop_thread", {}],
    ["move_thread_to_worktree", { branch: "b" }],
  ] as const)
    expect(call(name, { ...args, thread: "wide" })).rejects.toThrow("cannot use a thread that runs in");
  expect(call("group_threads", { threads: ["mine", "wide"], group: "G" })).rejects.toThrow("cannot use");
  expect(find("mine").group).toBeUndefined();
  for (const tool of tools.values()) expect(tool.offered!({ ...caller, delegate: true })).toBe(false);
});

test("other threads are renamed and organized at once", async () => {
  const { call, find, running } = setup(thread("other"));
  await call("rename_thread", { thread: "other", title: " Notes " });
  await call("organize_thread", { thread: "other", action: "snooze" });
  expect(find("other")).toMatchObject({ title: "Notes", snoozedUntil: snoozeForever });
  const until = "2999-01-01T10:00:00+01:00";
  await call("organize_thread", { thread: "other", action: "snooze", until });
  expect(find("other").snoozedUntil).toBe(Date.parse(until));
  expect(
    call("organize_thread", { thread: "other", action: "snooze", until: "2999-01-01T10:00" }),
  ).rejects.toThrow("time zone");
  await call("organize_thread", { thread: "other", action: "settle" });
  expect(find("other")).toMatchObject({ settled: true, snoozedUntil: undefined });
  await call("organize_thread", { thread: "other", action: "unsettle" });
  expect(find("other").settled).toBe(false);
  running.add("other");
  expect(call("organize_thread", { thread: "other", action: "archive" })).rejects.toThrow("is working");
});

test("the own thread settles only after its turn completed and was saved", async () => {
  const { call, find, finish, save } = setup();
  expect(await call("organize_thread", { action: "settle" })).toMatchObject({ whenTurnEnds: "settle" });
  finish("mine", "1", "completed");
  await settled();
  expect(find("mine").settled).toBe(false);
  save("mine", { messages: answered("1") });
  await settled();
  expect(find("mine").settled).toBe(true);
});

test("a failed turn, a waiting message or a later call leaves the own thread active", async () => {
  const failed = setup();
  await failed.call("organize_thread", { action: "settle" });
  failed.finish("mine", "1", "failed");
  failed.save("mine", { messages: answered("1") });
  await settled();
  expect(failed.find("mine").settled).toBe(false);

  const queued = setup();
  await queued.call("organize_thread", { action: "archive" });
  queued.finish("mine", "1", "completed");
  queued.save("mine", { messages: answered("1"), queue: [{ id: "q", text: "More" }] as never });
  await settled();
  expect(queued.find("mine").archivedAt).toBeUndefined();

  const undone = setup();
  await undone.call("organize_thread", { action: "settle" });
  await undone.call("organize_thread", { action: "pin" });
  undone.finish("mine", "1", "completed");
  undone.save("mine", { messages: answered("1") });
  await settled();
  expect(undone.find("mine")).toMatchObject({ settled: false, pinned: true });
});

test("a group is made once and found by its name again", async () => {
  const { call, find } = setup(thread("a"), thread("b"));
  await call("group_threads", { threads: ["mine", "a"], group: "Launch", icon: "🚀" });
  await call("group_threads", { threads: ["b"], group: "launch", icon: "LX" });
  const { group } = find("mine");
  expect(group).toMatchObject({ name: "Launch", icon: { kind: "emoji", emoji: "🚀" } });
  expect([find("a").group, find("b").group]).toEqual([group, group]);
  await call("group_threads", { threads: ["a"] });
  expect(find("a").group).toBeUndefined();
  expect(call("group_threads", { group: "X", icon: "long" })).rejects.toThrow("Give an emoji");
});

test("another agent gets a new session, and a level only if its model has it", async () => {
  const { call, find } = setup();
  await call("set_thread_model", { model: "sonnet" });
  expect(find("mine")).toMatchObject({ model: "sonnet", sessionId: "s", access: "auto" });
  await call("set_thread_model", { provider: "codex", model: "gpt", effort: "high" });
  expect(find("mine")).toMatchObject({ provider: "codex", model: "gpt", effort: "high" });
  expect(find("mine").sessionId).toBeUndefined();
  expect(call("set_thread_model", { effort: "max" })).rejects.toThrow("It has: high.");
  expect(call("set_thread_model", { provider: "kiro" })).rejects.toThrow("not installed");
});

test("waiting returns the answer once the thread is done", async () => {
  const { call, running, save, finish } = setup(thread("other", { access: "full-access" }));
  running.add("other");
  const waiting = call("wait_for_thread", { thread: "other" });
  await settled();
  save("other", { messages: answered("7", "All green") });
  finish("other", "7", "completed");
  expect(await waiting).toMatchObject({ state: "idle", turn: "completed", answer: "All green" });
  expect(await call("wait_for_thread", { thread: "other" })).toMatchObject({ answer: "All green" });
});

test("stopping asks more for another folder and leaves tasks to cancel_task", async () => {
  const { call, tools, running, cancelled } = setup(
    thread("near"),
    thread("far", { project: "q" }),
    thread("task", { agent: "delegate", parent: "mine" }),
  );
  const effect = tools.get("stop_thread")!.effect as (args: object, caller: Caller) => Promise<string>;
  expect(await effect({ thread: "near" }, caller)).toBe("app");
  expect(await effect({ thread: "far" }, caller)).toBe("outside");
  expect(call("stop_thread", { thread: "near" })).rejects.toThrow("not working");
  expect(call("stop_thread", { thread: "task" })).rejects.toThrow("cancel_task");
  running.add("near");
  expect(await call("stop_thread", { thread: "near" })).toMatchObject({ turn: "stopped" });
  expect(cancelled).toEqual(["near"]);
});

test("an idle thread moves to a worktree at once, with its idle side chat", async () => {
  const { call, find } = setup(
    thread("other", { sessionId: "o" }),
    thread("side", { side: true, parent: "other" }),
  );
  await call("move_thread_to_worktree", { thread: "other", branch: "fix" });
  expect(find("other")).toMatchObject({ worktree: "/p/trees/fix", moved: { from: ["/p"] } });
  expect(find("other").sessionId).toBeUndefined();
  expect(find("side").worktree).toBe("/p/trees/fix");
  expect(call("move_thread_to_worktree", { thread: "other", branch: "b" })).rejects.toThrow("already");
});

test("the own thread moves after the user's waiting messages and goes on there", async () => {
  const { call, find, finish, save, running, started, followed } = setup();
  await call("move_thread_to_worktree", { branch: "fix", next: "Run the tests" });
  finish("mine", "1", "completed");
  save("mine", { messages: answered("1"), queue: [{ id: "q", text: "More" }] as never });
  running.add("mine");
  await settled();
  expect(find("mine").worktree).toBeUndefined();
  finish("mine", "2", "completed");
  save("mine", { messages: [...answered("1"), ...answered("2")], queue: undefined });
  await followed;
  expect(started).toEqual([["mine", "/p/trees/fix", "Run the tests"]]);
});
