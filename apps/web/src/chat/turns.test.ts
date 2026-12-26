import { expect, test } from "bun:test";
import type { Message } from "@w-code/contracts";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { markCount, markOf, seen, turnAt, turnsOf } from "./turns";
import { initialCount, keepPlace } from "./readingPlace";

test("the first load includes the page the reader left open", () => {
  expect(initialCount("large", 900)).toBe(80);
  keepPlace("large", { index: 125, offset: 2 });
  expect(initialCount("large", 900)).toBe(775);
  keepPlace("large", undefined);
  expect(initialCount("large", 900)).toBe(80);
});

test("a turn is a message of the user with the last answer before the next one", () => {
  const messages: Message[] = [
    { role: "assistant", text: "Hello" },
    { role: "user", text: "One" },
    { role: "assistant", text: "First" },
    { role: "error", text: "limit" },
    { role: "user", text: CONTINUE_PROMPT },
    { role: "assistant", text: "Second" },
    { role: "assistant", text: " " },
    { role: "user", text: "Two" },
  ];
  expect(turnsOf(messages)).toEqual([
    { index: 1, text: "One", reply: "Second" },
    { index: 7, text: "Two", reply: "" },
  ]);
});

test("the current turn is the first whose message is on screen, or the one being read", () => {
  const view = { top: 100, bottom: 700 };
  const box = (top: number) => ({ top, bottom: top + 50 });
  expect(seen(3, [box(124), box(400), box(900)], view)).toEqual({ current: 0, first: 0, last: 1 });
  // The first one ends above the line, so the second one counts.
  expect(seen(3, [box(74), box(400), box(900)], view)).toEqual({ current: 1, first: 0, last: 1 });
  expect(seen(3, [box(-500), box(-200), box(900)], view)).toEqual({ current: 1, first: 1, last: 1 });
  expect(seen(3, [box(-900), box(-500), box(-200)], view)).toEqual({ current: 2, first: 2, last: 2 });
});

test("turns that are not rendered count as above the screen", () => {
  const view = { top: 0, bottom: 600 };
  expect(seen(10, [{ top: 300, bottom: 350 }], view)).toEqual({ current: 9, first: 8, last: 9 });
  expect(seen(10, [{ top: 900, bottom: 950 }], view)).toEqual({ current: 8, first: 8, last: 8 });
});

test("turns share marks once the rail is too short for one each", () => {
  expect(markCount(20, 160)).toBe(20);
  expect(markCount(200, 300)).toBe(61);
  expect(markCount(200, 0)).toBe(200);
  expect(markOf(3, 20, 20)).toBe(3);
  expect(markOf(0, 200, 61)).toBe(0);
  expect(markOf(199, 200, 61)).toBe(60);
  expect(turnAt(0.5, 201)).toBe(100);
  expect(turnAt(-1, 201)).toBe(0);
  expect(turnAt(2, 201)).toBe(200);
});
