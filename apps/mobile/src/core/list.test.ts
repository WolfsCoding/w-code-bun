import { expect, test } from "bun:test";
import type { Message, Thread } from "../../../../packages/protocol";
import { createThread } from "../../../workbench/app/state";
import { groupThreads, labelOf, type Row } from "./list";
import { searchRows } from "./search";
import { piecesOf } from "./work";

const thread = (title: string, updated: number, more: Partial<Thread> = {}): Thread => ({
  ...createThread("claude", { project: "p" }),
  id: title,
  title,
  updated,
  ...more,
});
const row = (thread: Thread, more: Partial<Row> = {}): Row => ({
  host: "desk",
  computer: "Desk",
  project: "orbit",
  thread,
  ...more,
});

test("what waits for the user is on top, and nothing that waits is hidden in another group", () => {
  const rows = [
    row(thread("old", 1)),
    row(thread("new", 5), { host: "studio" }),
    row(thread("asks", 2, { settled: true }), { busy: "Needs approval" }),
    row(thread("works", 3, { pinned: true }), { busy: "Thinking" }),
    row(thread("pinned", 1, { pinned: true })),
    row(thread("sleeps", 4, { snoozedUntil: 200 })),
    row(thread("woke", 4, { snoozedUntil: 50 })),
    row(thread("settled", 4, { settled: true })),
    row(thread("archived", 4, { archivedAt: 1 })),
  ];
  expect(
    groupThreads(rows, 100).map((group) => [
      group.title,
      ...group.rows.map((item) => item.thread.title),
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

test("a search finds titles first, then what a row names, then what was written, and says where", () => {
  const messages: Message[] = [
    { role: "user", text: "Please look at the login page of the shop, which loses the cart" },
    { role: "assistant", text: "The **cart** is kept now, see [the store](src/store.ts)." },
    { role: "error", text: "cart exploded" },
  ];
  const rows = [
    row(thread("Checkout", 9, { messages })),
    row(thread("Cart icon", 1)),
    row(thread("Colors", 5), { project: "shopping-cart" }),
    row(thread("Unrelated", 7)),
  ];
  const found = searchRows(rows, " CART ");
  expect(found.map((hit) => [hit.row.thread.title, hit.message])).toEqual([
    ["Cart icon", undefined],
    ["Colors", undefined],
    ["Checkout", 1],
  ]);
  expect(found[2].text).toBe("The cart is kept now, see the store.");
  // Every word has to be in the same place.
  expect(searchRows(rows, "loses cart")).toMatchObject([
    { message: 0, text: expect.stringMatching(/^You: /) },
  ]);
  expect(searchRows(rows, "cart nowhere")).toEqual([]);
  expect(searchRows(rows, "  ")).toEqual([]);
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
