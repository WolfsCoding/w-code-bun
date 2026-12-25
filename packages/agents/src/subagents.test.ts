import { expect, test } from "bun:test";
import type { ToolStep } from "./activity";
import type { AgentEvent, Subagent } from "./provider";
import { subagentTracker } from "./subagents";

function follow() {
  const events: AgentEvent[] = [];
  const track = subagentTracker((event) => events.push(event));
  return {
    events,
    shown: () => events.flatMap((event) => (event.type === "tool" ? event.value : [])),
    tool: (value: ToolStep) => track({ type: "tool", value }),
    agent: (value: Subagent) => track({ type: "subagent", value }),
    says: (agent: string, value: string) => track({ type: "subagentText", agent, value }),
  };
}

test("keeps an agent running until it is reported done, after its call returned", () => {
  const { shown, tool, agent, says } = follow();
  const call = { id: "a", name: "Agent", detail: "Read a file" };
  tool({ ...call, status: "running" });
  const started = { id: "t", step: "a", name: "Explore", task: "Go" };
  agent({ ...started, status: "running" });
  tool({ ...call, status: "completed" });
  expect(shown().at(-1)).toMatchObject({
    id: "a",
    status: "running",
    subagent: { title: "Read a file", kind: "Explore", steps: [] },
  });

  const read = { id: "r", name: "Bash", detail: "ls", agent: "t" };
  tool({ ...read, status: "running" });
  expect(shown().at(-1)!.subagent!.steps).toEqual([
    { id: "r", name: "Bash", status: "running", detail: "ls" },
  ]);
  tool({ ...read, status: "completed", output: "ok" });
  says("t", "There is one file");
  agent({ ...started, status: "completed" });
  const last = shown().at(-1)!;
  expect(last).toMatchObject({ status: "completed", subagent: { result: "There is one file" } });
  expect(last.subagent!.steps[0].status).toBe("completed");
  expect(last.subagent!.finished).toBeNumber();
});

test("counts the agents of an agent as its work, and shows its report", () => {
  const { shown, tool, agent } = follow();
  tool({ id: "a", name: "Agent", status: "running" });
  agent({ id: "t1", step: "a", task: "Look around\nin detail", status: "running" });
  tool({ id: "b", name: "Agent", status: "running", agent: "t1" });
  agent({ id: "t2", step: "b", parent: "t1", status: "running" });
  tool({ id: "g", name: "Grep", status: "running", agent: "t2" });
  agent({ id: "t2", step: "b", parent: "t1", status: "completed" });
  expect(shown().findLast((step) => step.id === "a")!.status).toBe("running");
  agent({ id: "t1", step: "a", status: "completed", report: "Found it" });
  expect(shown().at(-1)).toMatchObject({
    status: "completed",
    subagent: { result: "Found it" },
  });
  expect(
    shown()
      .at(-1)!
      .subagent!.steps.map((step) => step.name),
  ).toEqual(["Agent", "Grep"]);
});

test("passes every event on, and leaves other tools and unknown agents alone", () => {
  const { events, tool, agent, says } = follow();
  const read: ToolStep = { id: "r", name: "Read", status: "completed", output: "text" };
  tool(read);
  tool({ ...read, id: "x", agent: "gone" });
  says("gone", "Hello");
  agent({ id: "t", status: "running" });
  expect(events).toEqual([
    { type: "tool", value: read },
    { type: "tool", value: { ...read, id: "x", agent: "gone" } },
    { type: "subagentText", agent: "gone", value: "Hello" },
    { type: "subagent", value: { id: "t", status: "running" } },
  ]);
});

// Codex names the agent before it reports the call that started it.
test("finds the call of an agent that was reported first, and follows a further task", () => {
  const { shown, tool, agent } = follow();
  agent({ id: "t", name: "Scout", status: "running" });
  agent({ id: "t", name: "Scout", step: "s", task: "Check the tests", status: "running" });
  expect(shown()).toEqual([]);
  tool({ id: "s", name: "Agent", detail: "Check the tests", status: "completed" });
  agent({ id: "t", name: "Scout", step: "s", status: "completed", report: "All green" });
  expect(shown().at(-1)).toMatchObject({
    status: "completed",
    subagent: { title: "Check the tests", kind: "Scout", result: "All green" },
  });
  agent({ id: "t", name: "Scout", step: "s", status: "running", report: "All green" });
  expect(shown().at(-1)!.status).toBe("running");
});

test("ends an agent whose call failed", () => {
  const { shown, tool, agent } = follow();
  tool({ id: "a", name: "Agent", status: "running" });
  agent({ id: "t", step: "a", status: "running" });
  tool({ id: "a", name: "Agent", status: "failed", output: "No such agent" });
  expect(shown().at(-1)).toMatchObject({ status: "failed", subagent: { result: "No such agent" } });
});
