import { expect, test } from "bun:test";
import { createThread } from "../app/state";
import { chosen, openSwitcher, recentThreads, stepSwitcher } from "./recentThreads";

const thread = (id: string, updated: number, extra = {}) => ({
  ...createThread("codex", { project: "orbit" }),
  ...{ id, updated, title: id },
  ...extra,
});
const threads = [
  thread("a", 1),
  thread("b", 5),
  thread("c", 3),
  thread("d", 4),
  thread("blank", 9, { title: "New thread" }),
  thread("archived", 8, { archivedAt: 1 }),
];
const ids = (visits: string[]) => recentThreads(threads, visits).threads.map((t) => t.id);

test("visited threads come first, and the others by last activity", () => {
  expect(ids(["a", "blank", "c", "gone", "archived"])).toEqual(["a", "c", "b", "d"]);
  expect(recentThreads(threads, ["a", "blank", "c"]).visited).toBe(2);
});

test("a tap goes to the last thread, and the other way to the one visited the longest ago", () => {
  const recent = recentThreads(threads, ["a", "c", "d"]);
  expect(chosen(openSwitcher(recent, false, 1)!)).toBe("c");
  expect(chosen(openSwitcher(recent, false, -1)!)).toBe("d");
  // Nothing was visited before, so the end of the list is as far as it goes.
  expect(chosen(openSwitcher(recentThreads(threads, ["a"]), false, -1)!)).toBe("c");
});

test("with something else on screen a tap goes back to the thread below it", () => {
  const recent = recentThreads(threads, ["a", "c"]);
  expect(chosen(openSwitcher(recent, true, 1)!)).toBe("a");
  expect(openSwitcher(recentThreads([threads[0]], ["a"]), false, 1)).toBeUndefined();
  expect(openSwitcher(recentThreads([threads[0]], ["a"]), true, 1)).toBeDefined();
});

test("moving wraps around, shows the list and opens nothing on the current thread", () => {
  let open = openSwitcher(recentThreads(threads, ["a", "c"]), false, 1)!;
  expect(open.shown).toBe(false);
  open = stepSwitcher(open, -1);
  expect(open).toMatchObject({ at: 0, shown: true });
  expect(chosen(open)).toBeUndefined();
  expect(chosen(stepSwitcher(open, -1))).toBe("d");
});

test("ten threads show, or every visited one", () => {
  const many = Array.from({ length: 30 }, (_, i) => thread("t" + i, i));
  const order = (visits: number) =>
    openSwitcher(
      recentThreads(
        many,
        many.slice(0, visits).map((t) => t.id),
      ),
      false,
      1,
    )!.order.length;
  expect(order(2)).toBe(10);
  expect(order(14)).toBe(14);
});
