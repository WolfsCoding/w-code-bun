import { expect, test } from "bun:test";
import type { ToolStep } from "../../../packages/agents";
import type { Message } from "../../../packages/protocol";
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
  expect(announce(started, working, "everything")).toEqual(["Looking around.", "Ran ls", "Failed test"]);
  expect(announce(working, working, "everything")).toEqual([]);
  expect(announce(working, { ...working, busy: "Needs approval" }, "status")).toEqual([
    "Needs approval.",
  ]);
  expect(announce(working, done, "everything")).toEqual(["Agent finished. All good."]);
  const failed = { busy: "", messages: [user, { ...user, role: "error" as const, text: "No CLI" }] };
  expect(announce(started, failed, "status")).toEqual(["Agent failed. No CLI"]);
});

test("opening a finished thread says nothing", () => {
  const thread = { busy: "", messages: [reply] };
  expect(announce(thread, thread, "everything")).toEqual([]);
});
