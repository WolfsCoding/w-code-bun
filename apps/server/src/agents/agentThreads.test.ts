import { Database } from "bun:sqlite";
import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Job, Thread } from "@w-code/contracts";
import { agentThreads, maxAgentRuns } from "./agentThreads";

const thread = (id: string): Thread => ({
  id,
  title: id,
  project: "p",
  provider: "codex",
  model: "",
  access: "auto",
  messages: [],
  tabs: [],
  active: "",
  draft: "",
  updated: 1,
  pinned: false,
  settled: false,
});
const defaults = {
  running: () => false,
  steer: async () => false,
  cancel() {},
  threads: async () => [],
  whole: (item: Thread) => item,
  rootOf: () => "/p",
};

test("failed submissions free their slots and concurrent launches respect the run limit", async () => {
  using db = new Database(":memory:");
  const barrier = Promise.withResolvers<void>();
  const cause = Error("Workspace unavailable");
  let submitted = 0;
  const turns = agentThreads(db, {
    ...defaults,
    async run(job) {
      if (job.id === "bad") throw cause;
      submitted++;
      await barrier.promise;
      return new Response();
    },
  });
  const failure = await Effect.runPromise(Effect.flip(turns.start.effect(thread("bad"), "Hi", "me")));
  expect(failure).toMatchObject({ _tag: "ThreadOperationError", operation: "start a turn", cause });
  const pending = Array.from({ length: maxAgentRuns }, (_, i) =>
    turns.start(thread(String(i)), "Hi", "me"),
  );
  await expect(turns.start(thread("extra"), "Hi", "me")).rejects.toThrow("Wait for one to finish");
  expect(submitted).toBe(maxAgentRuns);
  barrier.resolve();
  await Promise.all(pending);
  expect((await turns.events(0)).turns).toHaveLength(maxAgentRuns);
  const waiting = turns.events(maxAgentRuns);
  turns.close();
  expect((await waiting).version).toBe(maxAgentRuns);
});

test("interrupting a submitted launch still publishes its committed seed and turn together", async () => {
  using db = new Database(":memory:");
  const claimed = Promise.withResolvers<void>();
  const started = Promise.withResolvers<Response>();
  const turns = agentThreads(db, {
    ...defaults,
    run(_, claim) {
      claim?.();
      claimed.resolve();
      return started.promise;
    },
  });
  const child = thread("child");
  const launch = Effect.runFork(turns.delegate.effect("parent", child, "Go", "Parent"));
  await claimed.promise;
  const interrupted = Effect.runPromise(Fiber.interrupt(launch));
  started.resolve(new Response());
  await interrupted;
  const [task] = turns.delegates("parent");
  expect(turns.unsaved([{ id: "p", name: "Test", root: "/p" }])).toEqual([child]);
  expect((await turns.events(-1)).turns).toMatchObject([{ id: task.turn, thread: child.id }]);
  turns.close();
});

test("overlapping child completions deliver one combined report and recovery cannot redeliver it", async () => {
  using db = new Database(":memory:");
  const parent = thread("parent");
  parent.messages = [{ role: "assistant", text: "Delegated", finishedAt: 1 }];
  const children = [thread("one"), thread("two")];
  const reports: Job[] = [];
  const delivered = Promise.withResolvers<void>();
  const deps: Parameters<typeof agentThreads>[1] = {
    ...defaults,
    threads: async () => [parent, ...children],
    async run(job, claim) {
      claim?.();
      if (job.id === parent.id) {
        reports.push(job);
        delivered.resolve();
      }
      return new Response();
    },
  };
  const turns = agentThreads(db, deps);
  for (const child of children) {
    const task = await turns.delegate(parent.id, child, "Go", parent.title);
    child.messages = [{ role: "assistant", turnId: task.turn, text: child.id + " done", finishedAt: 1 }];
  }
  await Promise.all(children.map(({ id }) => turns.ended(id)));
  await delivered.promise;
  expect(reports[0].userText).toContain("one done");
  expect(reports[0].userText).toContain("two done");
  expect(turns.delegates(parent.id).every((task) => task.collected)).toBeTrue();
  turns.close();
  const reopened = agentThreads(db, deps);
  await Effect.runPromise(reopened.recover.effect(() => []));
  expect(reports).toHaveLength(1);
  reopened.close();
});
