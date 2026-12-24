import { expect, test } from "bun:test";
import type { Subagent, ToolStep } from "../../../packages/agents";
import { subagentMessages, type SubagentEvent } from "./subagentTimeline";

const call: ToolStep = {
  id: "call",
  name: "Agent",
  status: "running",
  subagent: { title: "Find calls", started: 5, steps: [{ id: "g", name: "Grep", status: "running" }] },
};
const done: ToolStep = {
  ...call,
  status: "completed",
  subagent: { ...call.subagent!, finished: 9, result: "Two places." },
};
const turn = { turnId: "t", createdAt: 5 };
const agent = (value: Partial<Subagent>): SubagentEvent => ({
  type: "subagent",
  value: { id: "a", step: "call", task: "Find every call", status: "running", ...value },
});
const step = (id: string, owner: string, status: ToolStep["status"] = "completed"): SubagentEvent => ({
  type: "tool",
  value: { id, name: "Bash", detail: "ls " + id, output: "out " + id, status, agent: owner },
});
const says = (value: string, owner = "a"): SubagentEvent => ({
  type: "subagentText",
  agent: owner,
  value,
});

test("a subagent's own work reads like a thread, without that of others", () => {
  const events = [
    // Codex tells of an agent before the call that started it.
    { type: "subagent", value: { id: "a", status: "running" } } as const,
    agent({}),
    agent({ id: "other", step: "else", task: "Something else" }),
    says("I will look."),
    step("1", "a"),
    step("x", "other"),
    says("Not mine", "other"),
    step("2", "a", "running"),
  ];
  const [prompt, reply, ...rest] = subagentMessages(events, call, turn);
  expect(prompt).toMatchObject({ role: "user", text: "Find every call", ...turn });
  expect(reply).toMatchObject({ role: "assistant", text: "I will look.", answerStepIndex: 0 });
  expect(reply.steps).toEqual([
    { id: "1", name: "Bash", detail: "ls 1", output: "out 1", status: "completed" },
    { id: "2", name: "Bash", detail: "ls 2", output: "out 2", status: "running" },
  ]);
  expect(rest).toEqual([]);

  const report = "Two places.\n\nagentId: a";
  const ended = [...events, says("Two places."), agent({ status: "completed", report })];
  const [, last] = subagentMessages(ended, done, turn);
  expect(last).toMatchObject({ text: "Two places.", finishedAt: 9 });
  expect(last.workMessages).toEqual([{ stepIndex: 0, text: "I will look." }]);
  expect(last.steps![1].status).toBe("interrupted");
});

test("an agent of a subagent is one of its steps, and has a timeline of its own", () => {
  const events = [
    agent({}),
    step("inner", "a", "running"),
    agent({ id: "b", step: "inner", parent: "a", task: "Dig" }),
    step("3", "b"),
    says("Dug", "b"),
    agent({ id: "b", step: "inner", parent: "a", task: "Dig", status: "completed" }),
  ];
  const [, reply] = subagentMessages(events, call, turn);
  expect(reply.steps).toHaveLength(1);
  const [inner] = reply.steps!;
  expect(inner).toMatchObject({ status: "completed", subagent: { result: "Dug" } });
  const [prompt, answer] = subagentMessages(events, inner, turn);
  expect(prompt.text).toBe("Dig");
  expect(answer).toMatchObject({ text: "Dug", steps: [{ id: "3" }] });
});

test("without events it shows what the thread knows, and says how the agent ended", () => {
  expect(subagentMessages([], done, turn)).toMatchObject([
    { role: "user", text: "Find calls" },
    { role: "assistant", text: "Two places.", steps: [{ id: "g", status: "interrupted" }] },
  ]);
  const failed = { ...done, status: "failed" as const };
  expect(subagentMessages([], failed, turn).at(-1)).toMatchObject({
    role: "error",
    text: "Two places.",
    stoppedByUser: false,
  });
  const stopped = { ...done, status: "interrupted" as const };
  expect(subagentMessages([], stopped, turn).at(-1)).toMatchObject({ stoppedByUser: true });
});
