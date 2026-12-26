import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { Thread } from "@w-code/contracts";
import { baseline } from "@w-code/preferences";
import { threadCommands } from "./threadCommands";

type Deps = Parameters<typeof threadCommands>[0];
const item: Thread = {
  id: "thread",
  title: "Test",
  project: "project",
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
};
function commands(overrides: Partial<Deps>) {
  return threadCommands(
    {
      projects: () => [{ id: item.project, root: "/project", name: "Test" }],
      read: async () => [item],
      activity: () => "working",
      asks: () => [],
      cancel() {
        throw Error("A subscriber must not stop the turn");
      },
      respond: () => false,
      turnOf: () => "turn",
      follow: () => new ReadableStream(),
      senderOf: () => undefined,
      preferences: () => ({ ...baseline(), defaultAccess: "full-access" }),
      accounts: () => [],
      models: async () => [],
      createWorktree: async () => "/tree",
      change() {},
      start: async () => "turn",
      steer: async () => false,
      ...overrides,
    },
    { name: "CLI", most: "auto" },
  );
}

test("disconnect and fiber interruption release the journal reader without stopping the turn", async () => {
  for (const disconnect of [true, false]) {
    let cancelled = 0;
    const subscribed = Promise.withResolvers<void>();
    const stream = new ReadableStream<Uint8Array>({
      cancel() {
        cancelled++;
      },
    });
    const { threadWait } = commands({
      follow() {
        subscribed.resolve();
        return stream;
      },
    });
    const controller = new AbortController();
    const fiber = Effect.runFork(threadWait.effect(item.id, undefined, controller.signal));
    await subscribed.promise;
    if (disconnect) {
      controller.abort();
      expect(await Effect.runPromise(Fiber.join(fiber))).toEqual({
        thread: item.id,
        turn: "turn",
        status: "working",
      });
    } else await Effect.runPromise(Fiber.interrupt(fiber));
    expect(cancelled).toBe(1);
    expect(stream.locked).toBeFalse();
  }
});

test("a failed follow keeps its typed cause and the Promise adapter preserves the original error", async () => {
  const cause = Error("Unknown turn");
  const { threadWait } = commands({
    follow() {
      throw cause;
    },
  });
  const failure = await Effect.runPromise(Effect.flip(threadWait.effect(item.id)));
  expect(failure).toMatchObject({ _tag: "ThreadOperationError", operation: "follow the turn", cause });
  await expect(threadWait(item.id)).rejects.toBe(cause);
});

test("start is lazy, checks access before creating a worktree and uses the native turn operation once", async () => {
  const calls: string[] = [];
  const { threadStart } = commands({
    createWorktree: async (_, __, base) => {
      calls.push(base);
      return "/tree";
    },
    start: Object.assign(
      async () => {
        throw Error("Used the Promise adapter");
      },
      {
        effect: (thread: Thread) =>
          Effect.sync(() => {
            calls.push(thread.access, thread.worktree!);
            return "started";
          }),
      },
    ),
  });
  const input = { project: item.project, message: "Hello", worktree: "main" };
  const start = threadStart.effect(input);
  const refused = await Effect.runPromise(
    Effect.flip(threadStart.effect({ ...input, access: "full-access" })),
  );
  expect(refused._tag).toBe("ThreadRefusal");
  expect(calls).toEqual([]);
  expect(await Effect.runPromise(start)).toMatchObject({ turn: "started", title: "Hello" });
  expect(calls).toEqual(["main", "auto", "/tree"]);
});
