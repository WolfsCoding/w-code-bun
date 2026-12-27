import { expect, test } from "bun:test";
import type { ToolStep } from "@w-code/agents";
import type { Message } from "@w-code/contracts";
import { announce, shownWork, streamedMessage } from "./display";

const step = (id: string, status: ToolStep["status"]): ToolStep => ({
  id,
  name: "Command",
  detail: id,
  status,
});
const reply: Message = {
  role: "assistant",
  turnId: "t",
  text: "First.\n\nSecond is still",
  steps: [step("ls", "completed"), step("test", "failed")],
  workMessages: [{ stepIndex: 1, text: "Looking around.", commentary: true }],
  answerStepIndex: 2,
};

test("streaming holds back unfinished text only while the agent works", () => {
  const live = { streaming: "live", toolCalls: "showAll" } as const;
  const paragraph = { ...live, streaming: "paragraph" } as const;
  const turn = { ...live, streaming: "turn" } as const;
  expect(streamedMessage(reply, "Streaming…", live)).toBe(reply);
  expect(streamedMessage(reply, "Streaming…", paragraph).text).toBe("First.");
  expect(streamedMessage({ ...reply, text: "One" }, "Streaming…", paragraph).text).toBe("");
  // The agent went on to a tool, and what was shown for it stays when more text follows.
  expect(streamedMessage(reply, "Working…", paragraph)).toBe(reply);
  const longer = { ...reply, text: reply.text + " open" };
  expect(streamedMessage(longer, "Streaming…", paragraph, reply.text).text).toBe(reply.text);
  const progress = { ...reply, text: "", workMessages: [{ stepIndex: 2, text: "Now the" }] };
  expect(streamedMessage(progress, "Streaming…", paragraph).workMessages).toEqual([]);
  expect(streamedMessage(reply, "Working…", turn)).toMatchObject({ text: "", steps: reply.steps });
  expect(streamedMessage(reply, "Working…", { ...live, toolCalls: "zen" }).text).toBe("");
  for (const busy of [undefined, "", "Needs approval", "Waiting for input"])
    expect(streamedMessage(reply, busy, turn)).toBe(reply);
});

test("tool call choices keep failures, progress or nothing", () => {
  const items = [reply.steps![0], reply.workMessages![0], reply.steps![1], step("run", "running")];
  expect(shownWork(items, "showAll")).toBe(items);
  expect(shownWork(items, "hideSuccessful")).toEqual(items.slice(1));
  expect(shownWork(items, "hideAll")).toEqual([items[1]]);
  expect(shownWork(items, "zen")).toEqual([]);
  // What the user answered is part of the conversation in every mode.
  const answered = { ...step("question", "completed"), asked: [{ question: "Which?", answer: "This" }] };
  for (const mode of ["showAll", "hideSuccessful", "hideAll", "zen"] as const)
    expect(shownWork([items[0], answered], mode)).toContain(answered);
});

test("announcements cover a turn at each level of detail", () => {
  const user: Message = { role: "user", text: "Go", turnId: "t" };
  const empty: Message = { role: "assistant", text: "", turnId: "t" };
  const idle = { busy: "", messages: [] };
  const started = { busy: "Starting…", messages: [user, empty] };
  const working = { busy: "Streaming…", messages: [user, reply] };
  const done = { busy: "", messages: [user, { ...reply, text: "All good." }] };
  expect(announce(idle, started, "status")).toEqual(["Agent started working."]);
  expect(announce(started, working, "status")).toEqual([]);
  expect(announce(started, working, "messages")).toEqual(["Looking around."]);
  expect(announce(started, working, "everything")).toEqual([
    "Looking around.",
    "Ran ls",
    "Failed to run test",
  ]);
  expect(announce(working, working, "everything")).toEqual([]);
  expect(announce(working, { ...working, busy: "Needs approval" }, "status")).toEqual([
    "Needs approval.",
  ]);
  expect(announce(working, done, "everything")).toEqual(["Agent finished. All good."]);
  const failed = { busy: "", messages: [user, { ...user, role: "error" as const, text: "No CLI" }] };
  expect(announce(started, failed, "status")).toEqual(["Agent failed. No CLI"]);
});

test("a message the agent sent shows under every setting and is read out once", () => {
  const sent: ToolStep = {
    ...{ id: "sent", name: "mcp__w-code__send_to_user", status: "completed" },
    output: JSON.stringify({ sentMessage: "The draft." }),
  };
  for (const toolCalls of ["showAll", "hideSuccessful", "hideAll", "zen"] as const)
    expect(shownWork([sent], toolCalls)).toEqual([sent]);
  const user: Message = { role: "user", text: "Go", turnId: "t" };
  const at = (steps: ToolStep[]) => ({
    busy: "Working…",
    messages: [user, { ...reply, text: "", steps }],
  });
  const before = at(reply.steps!);
  const after = at([...reply.steps!, sent]);
  expect(announce(before, after, "everything")).toEqual(["The draft."]);
  expect(announce(after, after, "everything")).toEqual([]);
});

test("opening a finished thread says nothing", () => {
  const thread = { busy: "", messages: [reply] };
  expect(announce(thread, thread, "everything")).toEqual([]);
});

test("a message sent into the turn shows at once under every setting and is never read out as the agent's", () => {
  const steer = { stepIndex: 2, text: "Use tabs\n\nNot spaces", steer: true } as const;
  const steered: Message = { ...reply, text: "", workMessages: [...reply.workMessages!, steer] };
  const live = { streaming: "live", toolCalls: "showAll" } as const;
  expect(streamedMessage(steered, "Working…", { ...live, streaming: "turn" }).workMessages).toEqual([
    steer,
  ]);
  expect(streamedMessage(steered, "Working…", { ...live, streaming: "paragraph" }).workMessages).toEqual(
    steered.workMessages,
  );
  const items = [reply.steps![0], steer];
  for (const toolCalls of ["hideSuccessful", "hideAll", "zen"] as const)
    expect(shownWork(items, toolCalls)).toEqual([steer]);
  const user: Message = { role: "user", text: "Go", turnId: "t" };
  const before = { busy: "Working…", messages: [user, reply] };
  const after = { busy: "Working…", messages: [user, { ...steered, text: "More" }] };
  expect(announce(before, after, "messages")).toEqual([]);
});
