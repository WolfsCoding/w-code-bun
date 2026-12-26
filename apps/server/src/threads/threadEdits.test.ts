import { expect, test } from "bun:test";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import type { State, Thread } from "@w-code/contracts";
import { threadEdits } from "./threadEdits";

function setup(threads: Thread[], seeds: Thread[] = []) {
  let state = { threads } as State;
  const reloaded: string[] = [];
  const edits = threadEdits({
    store: {
      read: () => state,
      write: (next) => void (state = next),
      open: () => [],
    },
    reload: (project) => reloaded.push(project),
    unsaved: () => seeds,
    delivered: (saved) => {
      seeds = seeds.filter((seed) => !saved.some((thread) => thread.id === seed.id));
    },
  });
  const save = (thread: Thread) => {
    state = { ...state, threads: [thread, ...state.threads] };
    edits.persisted();
  };
  return { edits, save, reloaded, threads: () => state.threads, seeds: () => seeds };
}
const thread = (id: string, title = "") => ({ id, title, project: "p" }) as Thread;

test("a change reaches the saved thread and the pages, and no change reaches neither", async () => {
  const { edits, threads, reloaded } = setup([thread("a"), thread("b")]);
  await edits.edit("a", () => ({}));
  expect(reloaded).toEqual([]);
  await edits.edit("a", (before) => ({ title: before.id + "!" }));
  expect(threads()).toEqual([thread("a", "a!"), thread("b")]);
  expect(reloaded).toEqual(["p"]);
});

test("a change waits for the page that holds a new thread", async () => {
  const { edits, save, threads, seeds } = setup([], [thread("a")]);
  const edited = edits.edit("a", () => ({ title: "New" }));
  save(thread("a", "Old"));
  await edited;
  expect(threads()).toEqual([thread("a", "New")]);
  expect(seeds()).toHaveLength(1);
});

test("interrupting a persistence wait removes the subscription and leaves other editors active", async () => {
  const { edits, save, threads, reloaded } = setup([]);
  const pending = Promise.withResolvers<void>();
  let checks = 0;
  const cancelled = Effect.runFork(edits.edit.effect("a", () => ({ title: "Cancelled" })));
  const saved = Effect.runFork(
    edits.saved.effect("a", () => {
      checks++;
      pending.resolve();
      return false;
    }),
  );
  const live = edits.edit("b", () => ({ title: "Updated" }));
  await Effect.runPromise(Fiber.interrupt(cancelled));
  save(thread("a", "Original"));
  await pending.promise;
  await Effect.runPromise(Fiber.interrupt(saved));
  save(thread("b"));
  await live;
  expect(checks).toBe(1);
  expect(threads()).toEqual([thread("b", "Updated"), thread("a", "Original")]);
  expect(reloaded).toEqual(["p"]);
});

test("an abort during patch preparation prevents the write and reload", async () => {
  const { edits, threads, reloaded } = setup([thread("a", "Original")]);
  const stop = new AbortController();
  const reason = Error("Aborted before write");
  await expect(
    edits.edit(
      "a",
      () => {
        stop.abort(reason);
        return { title: "Cancelled" };
      },
      stop.signal,
    ),
  ).rejects.toBe(reason);
  expect(threads()).toEqual([thread("a", "Original")]);
  expect(reloaded).toEqual([]);
});

test("the end of a turn reaches everyone who waits for it, once", async () => {
  const { edits } = setup([thread("a")]);
  const ends = [edits.end("a"), edits.end("a")];
  const end = { turn: "1", outcome: "completed" as const };
  edits.ended("a", end);
  edits.ended("a", { turn: "2", outcome: "failed" });
  expect(await Promise.all(ends)).toEqual([end, end]);
});
