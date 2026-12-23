import { expect, test } from "bun:test";
import { claudeStep, codexStep, type ToolStep } from "./activity";
import { subagentTracker } from "./subagents";

const redact = (text: string) => text.replaceAll("hunter2hunter2", "••••");
function claude() {
  const shown: ToolStep[] = [];
  const tracker = subagentTracker((step) => shown.push(step));
  const open = new Map<string, ToolStep>();
  return {
    shown,
    /** Reads a line as a run does. Returns whether it belongs to a subagent. */
    read(frame: { type: string; message?: { content: object[] }; [key: string]: unknown }) {
      if (tracker.frame(frame, redact)) return true;
      for (const block of frame.message?.content ?? []) {
        const step = claudeStep(block, open);
        if (step) shown.push(tracker.step(step));
      }
      return false;
    },
  };
}
const use = (id: string, name: string, input: object, parent: string | null = null) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_use", id, name, input }] },
});
const result = (id: string, content: string, parent: string | null = null) => ({
  type: "user",
  parent_tool_use_id: parent,
  message: { content: [{ type: "tool_result", tool_use_id: id, content }] },
});
const says = (text: string, parent: string) => ({
  type: "assistant",
  parent_tool_use_id: parent,
  message: { content: [{ type: "text", text }] },
});

// The order Claude Code 2.1.355 reports a background agent in.
test("keeps Claude's background agent running until it is reported done", () => {
  const { shown, read } = claude();
  expect(
    read(use("a", "Agent", { description: "Read a file", prompt: "Go", subagent_type: "Explore" })),
  ).toBe(false);
  read({ type: "system", subtype: "task_started", tool_use_id: "a", is_backgrounded: true });
  read(result("a", "Async agent launched successfully."));
  expect(shown.at(-1)).toMatchObject({
    id: "a",
    status: "running",
    subagent: { title: "Read a file", kind: "Explore", steps: [] },
  });
  expect(shown.at(-1)!.output).toBeUndefined();

  expect(read(use("r", "Bash", { command: "echo hunter2hunter2" }, "a"))).toBe(true);
  expect(shown.at(-1)!.subagent!.steps).toEqual([
    { id: "r", name: "Bash", status: "running", detail: "echo ••••" },
  ]);
  expect(read(result("r", "ok", "a"))).toBe(true);
  expect(read(says("It says hunter2hunter2", "a"))).toBe(true);
  read({ type: "system", subtype: "task_notification", tool_use_id: "a", status: "completed" });
  const last = shown.at(-1)!;
  expect(last).toMatchObject({ status: "completed", subagent: { result: "It says ••••" } });
  expect(last.subagent!.steps[0].status).toBe("completed");
  expect(last.subagent!.finished).toBeNumber();
});

test("takes the result of an agent Claude waited for, and counts nested agents as its work", () => {
  const { shown, read } = claude();
  read(use("a", "Task", { prompt: "Look around\nin detail" }));
  read({ type: "system", subtype: "task_started", tool_use_id: "a" });
  read(use("b", "Agent", { description: "Deeper" }, "a"));
  read(use("g", "Grep", { pattern: "x" }, "b"));
  read({ type: "system", subtype: "task_notification", tool_use_id: "b", status: "completed" });
  expect(shown.at(-1)!.status).toBe("running");
  read(result("a", "Found it"));
  expect(shown.at(-1)).toMatchObject({
    status: "completed",
    subagent: { title: "Look around", result: "Found it" },
  });
  expect(shown.at(-1)!.subagent!.steps.map((step) => step.name)).toEqual(["Agent", "Grep"]);
});

test("leaves other tools and unknown children alone", () => {
  const { shown, read } = claude();
  read(use("r", "Read", { file_path: "a.ts" }));
  read(result("r", "text"));
  expect(shown.at(-1)).toMatchObject({ status: "completed", output: "text" });
  expect(shown.at(-1)!.subagent).toBeUndefined();
  expect(read(use("x", "Read", {}, "gone"))).toBe(true);
  expect(shown).toHaveLength(2);
});

// The items codex-cli 0.179.0 reports.
test("follows Codex's agents through its waits", () => {
  const shown: ToolStep[] = [];
  const tracker = subagentTracker((step) => shown.push(step));
  const read = (type: string, item: object) => {
    expect(tracker.frame({ type, item }, redact)).toBe(false);
    const step = codexStep(item, type === "item.completed");
    if (step) shown.push(tracker.step(step));
  };
  const spawn = { id: "s", type: "collab_tool_call", tool: "spawn_agent", prompt: "Check the tests" };
  read("item.started", { ...spawn, status: "in_progress" });
  read("item.completed", {
    ...spawn,
    status: "completed",
    receiver_thread_ids: ["t1"],
    agents_states: { t1: { status: "pending_init", message: null } },
  });
  expect(shown.at(-1)).toMatchObject({
    id: "s",
    status: "running",
    subagent: { title: "Check the tests" },
  });
  const wait = { id: "w", type: "collab_tool_call", tool: "wait", receiver_thread_ids: ["t1"] };
  read("item.completed", {
    ...wait,
    status: "completed",
    agents_states: { t1: { status: "completed", message: "All green" } },
  });
  expect(shown.findLast((step) => step.id === "s")).toMatchObject({
    status: "completed",
    subagent: { result: "All green" },
  });
});
