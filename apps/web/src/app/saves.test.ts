import { expect, test } from "bun:test";
import type { Project, State, Thread } from "@w-code/contracts";
import { stateSaves } from "./saves";
import { createThread } from "./state";

const project = (id: string): Project => ({ id, root: "/" + id, name: id });
const [a, b] = [project("a"), project("b")];
const thread = (title: string, project: string): Thread => ({
  ...createThread("codex", { project }),
  id: title,
  title,
});
const state = (threads: Thread[], more: Partial<State> = {}): State => ({
  ...{ threads, current: null, installed: [], theme: "midnight", fontSize: 13, wordWrap: false },
  ...more,
});
/** What each call names: the project, the changed threads and the removed ones. */
const calls = (saves: ReturnType<ReturnType<typeof stateSaves>["take"]>) =>
  saves.map(({ project, threads, removed }) => [project, threads.map(({ id }) => id), removed]);

test("only changed threads are sent, and a settled state sends nothing", () => {
  const [one, two, other] = [thread("one", "a"), thread("two", "a"), thread("other", "b")];
  const saves = stateSaves([one, two, other]);
  const take = (next: State) => calls(saves.take(next, [a, b]));
  // The first save also tells which thread is selected and what else the rows hold.
  expect(take(state([one, two, other]))).toEqual([
    ["a", [], []],
    ["b", [], []],
  ]);
  expect(take(state([one, two, other]))).toEqual([]);
  const renamed = { ...two, title: "Renamed" };
  const added = thread("new", "b");
  expect(take(state([one, renamed, added, other]))).toEqual([
    ["a", ["two"], []],
    ["b", ["new"], []],
  ]);
  expect(take(state([renamed, added, other]))).toEqual([["a", [], ["one"]]]);
  expect(take(state([renamed, added, other], { threadbar: { width: 300 } as never }))).toEqual([
    [undefined, [], []],
  ]);
});

test("a moved thread arrives in one project before it leaves the other, in both directions", () => {
  const [one, other] = [thread("one", "a"), thread("other", "b")];
  const saves = stateSaves([one, other]);
  saves.take(state([one, other]), [a, b]);
  const swapped = [
    { ...one, project: "b" },
    { ...other, project: "a" },
  ];
  expect(calls(saves.take(state(swapped), [a, b]))).toEqual([
    ["a", ["other"], []],
    ["b", ["one"], []],
    ["a", [], ["one"]],
    ["b", [], ["other"]],
  ]);
});

test("a thread that went to a project outside the list keeps its place in the old one", () => {
  const one = thread("one", "a");
  const saves = stateSaves([one]);
  saves.take(state([one]), [a]);
  expect(calls(saves.take(state([{ ...one, project: "b" }]), [a]))).toEqual([]);
});

test("what did not reach the host is sent again, along with what was removed", () => {
  const [one, two] = [thread("one", "a"), thread("two", "a")];
  const saves = stateSaves([one, two]);
  saves.take(state([one, two]), [a]);
  const next = state([{ ...one, title: "Renamed" }]);
  const lost = saves.take(next, [a]);
  saves.failed(lost);
  expect(calls(saves.take(next, [a]))).toEqual([
    ["a", ["one"], []],
    ["a", [], ["two"]],
  ]);
  expect(saves.take(next, [a])).toEqual([]);
});

test("an empty scratch project is not saved, and a project that left the list removes nothing", () => {
  const one = thread("one", "a");
  const saves = stateSaves([one]);
  expect(calls(saves.take(state([one]), [a, b], "b"))).toEqual([["a", [], []]]);
  saves.forget("a");
  expect(calls(saves.take(state([]), [a, b], "b"))).toEqual([["a", [], []]]);
});
