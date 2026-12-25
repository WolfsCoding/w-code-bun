import { expect, test } from "bun:test";
import type { AgentTask } from "../../../packages/agents";
import type { Message } from "../../../packages/protocol";
import { taskList } from "./taskList";

const task = (text: string, status: AgentTask["status"]) => ({ text, status });
const tasks = [task("Read", "completed"), task("Write", "running"), task("Test", "pending")];
const turn = (tasks?: AgentTask[]): Message[] => [
  { role: "user", text: "Go" },
  { role: "assistant", text: "", tasks },
];

test("names the step the agent works on", () => {
  expect(taskList({ messages: turn(tasks) }, true)).toEqual({ tasks, done: 1, note: "Write" });
  const next = [tasks[0], tasks[2]];
  expect(taskList({ messages: turn(next) }, true).note).toBe("Test");
  expect(taskList({ messages: turn([tasks[0]]) }, true).note).toBe("All done");
});

test("nothing runs once the turn is over, also after a failure", () => {
  const messages: Message[] = [...turn(tasks), { role: "error", text: "Stopped" }];
  const { tasks: shown, note } = taskList({ messages }, false);
  expect(shown.map(({ status }) => status)).toEqual(["completed", "pending", "pending"]);
  expect(note).toBe("Write");
});

test("the list of an earlier turn is not shown again", () => {
  expect(taskList({ messages: [...turn(tasks), ...turn()] }, true).tasks).toEqual([]);
  expect(taskList({ messages: [...turn(tasks), { role: "user", text: "x" }] }, true).tasks).toEqual([]);
  expect(taskList({ messages: [] }, false).tasks).toEqual([]);
});
