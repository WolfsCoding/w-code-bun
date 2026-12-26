import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import type { AgentLink } from "@w-code/contracts";
import { agentServer, type Caller } from "./agentServer";
import { agentTools } from "./agentTools";
import type { Delegate } from "./delegatedTasks";

const unused = (): never => {
  throw Error("Unexpected host call");
};
const caller: Caller = {
  thread: "parent",
  turn: "turn",
  root: "/project",
  access: "full-access",
  provider: "codex",
  signal: new AbortController().signal,
  delegate: false,
  ask: unused,
};
type Deps = Parameters<typeof agentTools>[0];
function tools(overrides: Partial<Deps>) {
  return agentTools({
    threads: {
      start: unused,
      steer: unused,
      delegate: unused,
      delegates: unused,
      done: unused,
      stop: unused,
      collect: unused,
    },
    read: unused,
    whole: unused,
    activity: unused,
    cancel: unused,
    projects: unused,
    rootOf: unused,
    accounts: unused,
    models: unused,
    workspace: unused,
    pulls: unused,
    issues: unused,
    createWorktree: unused,
    ownFolder: unused,
    addProject: unused,
    updateProject: unused,
    link: unused,
    ...overrides,
  });
}

test("a disconnected task waiter leaves even the completed results uncollected", async () => {
  const task: Delegate = { thread: "a", turn: "1", title: "First", parent: caller.thread, started: 1 };
  const second = { ...task, thread: "b", title: "Second" };
  task.ending = { outcome: "completed", text: "Done" };
  const started = Promise.withResolvers<void>();
  const finish = Promise.withResolvers<void>();
  const collected: Delegate[] = [];
  const wait = tools({
    threads: {
      start: unused,
      steer: unused,
      delegate: unused,
      stop: unused,
      delegates: () => [task, second],
      done: async (item) => {
        if (item.ending) return;
        started.resolve();
        await finish.promise;
      },
      collect: (items) => collected.push(...items),
    },
  }).find((tool) => tool.name === "wait_for_tasks")!;
  const connection = new AbortController();
  const pending = Effect.runPromise(wait.run.effect!({}, caller, connection.signal));
  await started.promise;
  const reason = Error("Disconnected");
  connection.abort(reason);
  await expect(pending).rejects.toBe(reason);
  expect(collected).toEqual([]);
  second.ending = { outcome: "completed", text: "Also done" };
  finish.resolve();
  await wait.run({}, caller, caller.signal);
  expect(collected).toEqual([task, second]);
});

test("dispatch composes the injected issue tracker and links the created issue exactly once", async () => {
  const scope = { repository: "project", host: "tracker.example.invalid" };
  const links: AgentLink[] = [];
  const writes: string[] = [];
  const tool = tools({
    issues: async () => ({
      scope,
      list: unused,
      detail: unused,
      comments: unused,
      options: unused,
      change: unused,
      async create({ title }) {
        writes.push(title);
        return { ...scope, title, number: 123, url: "https://tracker.example.invalid/123" };
      },
    }),
    link: (link) => links.push(link),
  }).find((tool) => tool.name === "create_issue")!;
  const server = agentServer();
  server.register({ ...tool, run: Object.assign(() => unused(), { effect: tool.run.effect }) });
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    body: JSON.stringify({
      id: 1,
      method: "tools/call",
      params: { name: tool.name, arguments: { title: "  Example  " } },
    }),
  });
  const answer = await (await server.fetch(request, caller)).text();
  expect(answer).toContain("tracker.example.invalid/123");
  expect(writes).toEqual(["Example"]);
  expect(links).toMatchObject([{ thread: caller.thread, issue: { ...scope, number: 123 } }]);
});
