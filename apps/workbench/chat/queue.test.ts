import { expect, test } from "bun:test";
import type { FollowUp } from "../../../packages/protocol";
import {
  editQueued,
  enqueue,
  moveQueued,
  nextQueued,
  queueNotice,
  removeQueued,
  steerBlock,
} from "./queue";

const item = (id: string): FollowUp => ({ id, text: "Message " + id });
const ids = (queue?: FollowUp[]) => queue?.map((entry) => entry.id);

test("a follow-up joins the end of the queue, or the front when it was meant for the running turn", () => {
  expect(ids(enqueue({}, item("a")).queue)).toEqual(["a"]);
  const queue = [item("a"), item("b")];
  expect(ids(enqueue({ queue }, item("c")).queue)).toEqual(["a", "b", "c"]);
  expect(ids(enqueue({ queue }, item("c"), true).queue)).toEqual(["c", "a", "b"]);
});

test("queued follow-ups move one place and stay inside the queue", () => {
  const queue = [item("a"), item("b"), item("c")];
  expect(ids(moveQueued({ queue }, "c", -1).queue)).toEqual(["a", "c", "b"]);
  expect(ids(moveQueued({ queue }, "a", 1).queue)).toEqual(["b", "a", "c"]);
  expect(moveQueued({ queue }, "a", -1)).toEqual({});
  expect(moveQueued({ queue }, "c", 1)).toEqual({});
  expect(moveQueued({ queue }, "gone", 1)).toEqual({});
});

test("an edit changes the text of one follow-up and keeps its attachments and plan", () => {
  const queue = [
    { ...item("a"), plan: true, attachments: [{ name: "notes.md", text: "n" }] },
    item("b"),
  ];
  expect(editQueued({ queue }, "a", "Revised").queue).toEqual([
    { ...queue[0], text: "Revised" },
    queue[1],
  ]);
});

test("removing the last follow-up ends a pause, removing another keeps it", () => {
  const queue = [item("a"), item("b")];
  expect(removeQueued({ queue, queueHeld: true }, "a")).toEqual({ queue: [queue[1]], queueHeld: true });
  expect(removeQueued({ queue: [queue[0]], queueHeld: true }, "a")).toEqual({
    queue: [],
    queueHeld: false,
  });
});

test("only a Claude turn in the same mode takes a message while it works", () => {
  const asked = [{ role: "user" as const, text: "Go" }];
  const planning = [{ role: "user" as const, text: "Go", plan: true as const }];
  expect(steerBlock({ provider: "claude", messages: asked }, {})).toBeUndefined();
  expect(steerBlock({ provider: "claude", messages: planning }, { plan: true })).toBeUndefined();
  expect(steerBlock({ provider: "codex", messages: asked }, {})).toBe(
    "Codex reads no messages while it works",
  );
  expect(steerBlock({ provider: "claude", messages: asked }, { plan: true })).toBe(
    "A plan needs a turn of its own",
  );
  expect(steerBlock({ provider: "claude", messages: planning }, {})).toBe("The running turn only plans");
});

test("a completed turn starts the first follow-up unless the queue is paused", () => {
  const queue = [item("a"), item("b")];
  expect(nextQueued({ queue })?.id).toBe("a");
  expect(nextQueued({ queue, queueHeld: true })).toBeUndefined();
  expect(nextQueued({})).toBeUndefined();
});

test("a waiting queue says whether the last turn was stopped or failed", () => {
  expect(queueNotice([{ role: "assistant", text: "Done" }])).toBe("Waiting to be sent");
  expect(queueNotice([{ role: "error", text: "Stopped", stoppedByUser: true }])).toBe(
    "Waiting: the last turn was stopped",
  );
  expect(queueNotice([{ role: "error", text: "rate limited" }])).toBe("Waiting: the last turn failed");
});
