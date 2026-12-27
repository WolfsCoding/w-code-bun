import { expect, test } from "bun:test";
import type { FollowUp } from "@w-code/contracts";
import { createThread } from "../app/state";
import {
  beginEdit,
  endEdit,
  enqueue,
  enterIntent,
  followUpAction,
  holdDraft,
  moveQueued,
  nextQueued,
  otherShortcut,
  queueNotice,
  removeQueued,
  sendLabel,
  sendsAfterEdit,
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

test("an edit takes the message box with its files, and gives the draft back", () => {
  const notes = { name: "notes.md", text: "n" };
  const picture = { name: "a.png", image: "data:" };
  const queue = [{ ...item("a"), attachments: [notes] }, item("b")];
  const own = { draft: "Unsent", attachments: [picture], queue };
  const thread = { ...createThread("codex", { project: "orbit" }), ...own };
  const editing = { ...thread, ...beginEdit(thread, "a", true) };
  expect(editing).toMatchObject({ draft: "Message a", attachments: [notes], queueHeld: true });
  expect(nextQueued(editing)).toBeUndefined();
  expect(beginEdit(editing, "b", true)).toEqual({});

  const changed = { ...editing, draft: "Revised", attachments: [notes, picture] };
  const back = { draft: "Unsent", attachments: [picture], editing: undefined, queueHeld: false };
  expect(endEdit(changed, true)).toEqual({
    ...back,
    queue: [{ id: "a", text: "Revised", attachments: [notes, picture] }, queue[1]],
  });
  expect(endEdit(changed, false)).toEqual({ ...back, queue });
  // Another window sent or removed it meanwhile.
  expect(ids(endEdit({ ...changed, queue: [queue[1]] }, true).queue)).toEqual(["a", "b"]);
  expect(ids(endEdit({ ...changed, queue: [queue[1]] }, false).queue)).toEqual(["b"]);
});

test("the queue goes on after an edit only if a turn completed that would have started it", () => {
  const thread = { ...createThread("codex", { project: "orbit" }), queue: [item("a")] };
  const edit = (queueHeld: boolean, running: boolean) => {
    const held = { ...thread, queueHeld };
    return { ...held, ...beginEdit(held, "a", running) };
  };
  expect(sendsAfterEdit(edit(false, true), false)).toBeTrue();
  expect(sendsAfterEdit(edit(false, true), true)).toBeFalse();
  expect(sendsAfterEdit(edit(true, true), false)).toBeFalse();
  expect(sendsAfterEdit(edit(false, false), false)).toBeFalse();
  const failed = { ...edit(false, true), messages: [{ role: "error" as const, text: "Failed" }] };
  expect(sendsAfterEdit(failed, false)).toBeFalse();
  expect(endEdit(edit(true, true), true).queueHeld).toBeTrue();
});

test("removing the last follow-up ends a pause, removing another keeps it", () => {
  const queue = [item("a"), item("b")];
  expect(removeQueued({ queue, queueHeld: true }, "a")).toEqual({ queue: [queue[1]], queueHeld: true });
  expect(removeQueued({ queue: [queue[0]], queueHeld: true }, "a")).toEqual({
    queue: [],
    queueHeld: false,
  });
});

test("a running turn takes a message, but no command and for Claude no folder it was not started with", () => {
  const text = "See /shared";
  const attachments = [{ name: "/shared", folder: true as const }];
  expect(steerBlock({ provider: "claude" }, { text })).toBeUndefined();
  expect(
    steerBlock({ provider: "claude", folders: ["/shared"] }, { text, attachments }),
  ).toBeUndefined();
  expect(steerBlock({ provider: "claude" }, { text, attachments })).toBe(
    "A new folder needs a turn of its own",
  );
  expect(steerBlock({ provider: "codex" }, { text, attachments })).toBeUndefined();
  for (const command of ["/compact", "/goal ship it", "/plugin:tidy src"])
    expect(steerBlock({ provider: "codex" }, { text: command })).toBe(
      "A command needs a turn of its own",
    );
  expect(steerBlock({ provider: "codex" }, { text: "/usr/bin is full" })).toBeUndefined();
});

test("Enter sends, and the key for the other action depends on the send shortcut", () => {
  expect(enterIntent("enter", "hi", false, false)).toBe("send");
  expect(enterIntent("enter", "hi", true, false)).toBe("other");
  expect(enterIntent("enter", "hi", false, true)).toBeUndefined();
  expect(enterIntent("enter", "hi", true, true)).toBeUndefined();
  expect(otherShortcut("enter", "hi")).toBe("Control+Enter");
  for (const shortcut of ["mod-enter", "mod-enter-multiline"] as const) {
    expect(enterIntent(shortcut, "a\nb", false, false)).toBeUndefined();
    expect(enterIntent(shortcut, "a\nb", true, false)).toBe("send");
    expect(enterIntent(shortcut, "a\nb", true, true)).toBe("other");
    expect(enterIntent(shortcut, "hi", false, true)).toBeUndefined();
    expect(otherShortcut(shortcut, "a\nb")).toBe("Control+Shift+Enter");
  }
  expect(enterIntent("mod-enter", "hi", false, false)).toBeUndefined();
  expect(enterIntent("mod-enter-multiline", "hi", false, false)).toBe("send");
  expect(enterIntent("mod-enter-multiline", "hi", true, false)).toBe("other");
  expect(enterIntent("mod-enter-multiline", "hi", true, true)).toBeUndefined();
  expect(otherShortcut("mod-enter-multiline", "hi")).toBe("Control+Enter");
  expect(otherShortcut("mod-enter-multiline", "a\nb", true)).toBe("Meta+Shift+Enter");
});

test("a follow-up does the preferred action, the other one when asked, and queues where it cannot steer", () => {
  expect(followUpAction("steer", false, undefined)).toBe("steer");
  expect(followUpAction("steer", true, undefined)).toBe("queue");
  expect(followUpAction("queue", false, undefined)).toBe("queue");
  expect(followUpAction("queue", true, undefined)).toBe("steer");
  const block = "Codex reads no messages while it works";
  expect(followUpAction("steer", false, block)).toBe("queue");
  expect(followUpAction("queue", true, block)).toBe("queue");
});

test("the send button says what a message sent now does", () => {
  expect(sendLabel(undefined, undefined, false)).toEqual({ name: "Send message" });
  expect(sendLabel(undefined, undefined, true)).toEqual({ name: "Queue message" });
  expect(sendLabel(undefined, undefined, false, "next")).toEqual({
    name: "Send message",
    tip: "Send message · open next thread with",
  });
  expect(sendLabel(undefined, undefined, false, "background")).toEqual({
    name: "Send message",
    tip: "Send message · in the background with",
  });
  expect(sendLabel("steer", undefined, false)).toEqual({
    name: "Steer message",
    tip: "Steer message · queue it instead with",
  });
  expect(sendLabel("queue", undefined, true)).toEqual({
    name: "Queue message",
    tip: "Queue message · steer it instead with",
  });
  expect(sendLabel("queue", "Codex reads no messages while it works", true)).toEqual({
    name: "Queue message",
    tip: "Queue message · Codex reads no messages while it works",
  });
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

test("a held message waits behind the queue with its files, and an empty one stays a draft", () => {
  const thread = {
    ...createThread("codex", { project: "orbit" }),
    draft: "Fix it",
    attachments: [{ name: "a.md", text: "a" }],
  };
  const held = holdDraft({ ...thread, queue: [item("a")] });
  expect(held).toMatchObject({ draft: "", attachments: [] });
  expect(held.queue?.[1]).toMatchObject({ text: "Fix it", attachments: thread.attachments });
  expect(holdDraft({ ...thread, draft: " " }).queue).toHaveLength(1);
  expect(holdDraft({ ...thread, draft: " ", attachments: [] })).toEqual({});
});
