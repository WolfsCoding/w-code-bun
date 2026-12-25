import { expect, test } from "bun:test";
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

test("the end of a turn reaches everyone who waits for it, once", async () => {
  const { edits } = setup([thread("a")]);
  const ends = [edits.end("a"), edits.end("a")];
  const end = { turn: "1", outcome: "completed" as const };
  edits.ended("a", end);
  edits.ended("a", { turn: "2", outcome: "failed" });
  expect(await Promise.all(ends)).toEqual([end, end]);
});
