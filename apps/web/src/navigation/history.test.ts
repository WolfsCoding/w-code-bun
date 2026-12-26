import { expect, test } from "bun:test";
import { step, visit, type Place, type Visits } from "./history";

const pull = (number: number) => ({ repository: "acme/orbit", number });
const thread = (id: string): Place => ({ thread: id });
const pulls = (id: string, number?: number): Place => ({
  thread: id,
  page: "Pull Requests",
  pull: number ? pull(number) : null,
});
const walk = (...places: Place[]) => places.reduce<Visits>(visit, { places: [], at: -1 });
const always = () => true;

test("a page, and each pull request on it, is a step of its own", () => {
  const visits = walk(thread("a"), pulls("a"), pulls("a", 4), pulls("a", 4), pulls("a", 7), thread("a"));
  expect(visits.places).toEqual([thread("a"), pulls("a"), pulls("a", 4), pulls("a", 7), thread("a")]);
  expect(step(visits, -1, always)).toBe(3);
  expect(step(visits, 1, always)).toBeUndefined();
});

test("the same pull request read again with more fields is no new step", () => {
  const visits = walk(pulls("a", 4));
  const row = { ...pull(4), repository: "Acme/Orbit", title: "Tags" };
  expect(visit(visits, { thread: "a", page: "Pull Requests", pull: row })).toBe(visits);
});

test("going on from an earlier place drops what came after it", () => {
  const visits = walk(thread("a"), thread("b"), thread("c"));
  expect(visit({ ...visits, at: 0 }, pulls("a"))).toEqual({ places: [thread("a"), pulls("a")], at: 1 });
});

test("a removed thread is passed over, and so is the place already on screen", () => {
  const visits = walk(thread("a"), thread("gone"), thread("a"));
  const there = (id: string) => id !== "gone";
  expect(step(visits, -1, there)).toBeUndefined();
  expect(step(walk(thread("b"), ...visits.places), -1, there)).toBe(0);
});
