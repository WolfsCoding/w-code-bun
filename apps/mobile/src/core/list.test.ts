import { expect, test } from "bun:test";
import type { Message, Thread } from "../../../../packages/protocol";
import { createThread } from "../../../workbench/app/state";
import { groupThreads, labelOf } from "./list";
import { piecesOf } from "./work";

const thread = (title: string, updated: number, more: Partial<Thread> = {}): Thread => ({
  ...createThread("claude", { project: "p" }),
  id: title,
  title,
  updated,
  ...more,
});

test("what waits for the user is on top, and nothing that waits is hidden in another group", () => {
  const threads = [
    thread("New thread", 9),
    thread("old", 1),
    thread("new", 5),
    thread("asks", 2, { settled: true }),
    thread("works", 3, { pinned: true }),
    thread("pinned", 1, { pinned: true }),
    thread("sleeps", 4, { snoozedUntil: 200 }),
    thread("woke", 4, { snoozedUntil: 50 }),
    thread("settled", 4, { settled: true }),
    thread("archived", 4, { archivedAt: 1 }),
    thread("side chat", 4, { side: true, parent: "new" }),
  ];
  const busy = { asks: "Needs approval", works: "Thinking" };
  expect(
    groupThreads({ threads, busy }, 100).map((group) => [
      group.title,
      ...group.threads.map((t) => t.title),
    ]),
  ).toEqual([
    ["Needs you", "asks"],
    ["Working", "works"],
    ["Pinned", "pinned"],
    ["Recent", "new", "woke", "old"],
    ["Snoozed", "sleeps"],
    ["Settled", "settled"],
  ]);
  const failed = thread("t", 1, { messages: [{ role: "error", text: "It broke" }] });
  expect(labelOf(failed, undefined)).toBe("Failed");
  expect(labelOf(failed, "Thinking")).toBe("Thinking");
});

test("work before an answer keeps its order, with what the user sent in between", () => {
  const step = (id: string, status: "completed" | "failed" = "completed") => ({
    id,
    name: "Read",
    status,
  });
  const sent = {
    ...step("sent"),
    name: "mcp__w-code__send_to_user",
    output: JSON.stringify({ sentMessage: "The draft." }),
  };
  const message: Message = {
    role: "assistant",
    text: "Done",
    steps: [step("workspace-preparation:1"), step("a"), step("b"), step("c"), sent, step("d")],
    workMessages: [
      { stepIndex: 1, text: "First I look" },
      { stepIndex: 3, text: "also the tests", steer: true },
    ],
  };
  expect(piecesOf(message)).toEqual([
    { text: "First I look" },
    { steps: [step("a"), step("b")] },
    { text: "also the tests", steer: true },
    { steps: [step("c")] },
    { text: "The draft." },
    { steps: [step("d")] },
  ]);
});
