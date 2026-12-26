import { expect, test } from "bun:test";
import type { Message, Thread } from "@w-code/contracts";
import { createThread } from "../app/state";
import { activity, sameActivity } from "./activity";

// A Wednesday.
const now = new Date(2026, 11, 23, 15).getTime();
const sent = (turnId: string, ...date: [month: number, day: number, hour?: number]): Message => ({
  role: "user",
  text: turnId,
  turnId,
  createdAt: new Date(2026, ...date).getTime(),
});
const thread = (messages: Message[], parent?: Thread): Thread => ({
  ...createThread("codex", { project: "orbit" }, parent),
  messages,
});

test("counts what was sent on each calendar day of the past year", () => {
  const { total, used, span, weeks } = activity(
    [
      thread([
        sent("late", 11, 22, 23),
        { ...sent("late", 11, 22, 23), role: "assistant" },
        sent("early", 11, 23, 0),
        { role: "user", text: "Saved before messages had a time" },
      ]),
      thread([sent("other", 11, 23, 9)]),
      thread([{ ...sent("old", 0, 1), createdAt: 1 }]),
    ],
    now,
  );
  expect({ total, used, span }).toEqual({ total: 3, used: 2, span: 1 });
  expect(weeks).toHaveLength(53);
  expect(weeks[0].map(({ count }) => count)).toEqual([0, 0, 1, 2]);
  expect(weeks[1].map(({ date }) => date.getDate())).toEqual([13, 14, 15, 16, 17, 18, 19]);
});

test("counts messages a fork copied once, also imported ones without a turn", () => {
  const { turnId: _, ...imported } = sent("imported", 11, 21);
  const parent = thread([imported, sent("asked", 11, 22)]);
  const fork = thread([...parent.messages, sent("after", 11, 23)], parent);
  expect(activity([parent, fork], now).total).toBe(3);
  expect(activity([fork], now).total).toBe(3);
});

test("shades a day by how it compares to the other busy days", () => {
  const busy = [1, 2, 3, 90].flatMap((count, day) =>
    Array.from({ length: count }, (_, i) => sent(day + "-" + i, 11, 13 + day)),
  );
  const { span, weeks } = activity([thread(busy)], now);
  expect(span).toBe(2);
  const levels = weeks[1].map(({ level }) => level);
  expect(levels).toEqual([1, 2, 3, 4, 0, 0, 0]);
});

test("stays the same while a reply streams in, and changes with a new message", () => {
  const asked = thread([sent("asked", 11, 22), { role: "assistant", text: "One" }]);
  const other = thread([sent("other", 11, 21)]);
  const streamed = {
    ...asked,
    messages: [asked.messages[0], { ...asked.messages[1], text: "One two" }],
  };
  expect(sameActivity([asked, other], [streamed, other])).toBe(true);
  const next = { ...asked, messages: [...asked.messages, sent("next", 11, 23)] };
  expect(sameActivity([asked, other], [next, other])).toBe(false);
  expect(sameActivity([asked, other], [asked])).toBe(false);
  expect(sameActivity([asked], [other])).toBe(false);
});
