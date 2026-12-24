import { expect, test } from "bun:test";
import type { AgentGoal } from "../../../packages/agents";
import type { Message, Thread } from "../../../packages/protocol";
import { goalOf } from "./goal";

const goal = (status: AgentGoal["status"]): AgentGoal => ({ objective: "Ship it", status });
const reply = (createdAt: number, more: Partial<Message> = {}): Message => ({
  role: "assistant",
  text: "Hi",
  turnId: "t" + createdAt,
  createdAt,
  ...more,
});
const thread = (messages: Message[], more: Partial<Thread> = {}) =>
  ({ provider: "codex", sessionId: "s", messages, ...more }) as Thread;

test("a goal lasts over later turns until its session or the user ends it", () => {
  const set = [reply(1, { goal: goal("active") }), reply(2, { goal: goal("paused") }), reply(3)];
  expect(goalOf(thread(set))?.status).toBe("paused");
  expect(goalOf(thread([...set, reply(4, { goal: null }), reply(5)]))).toBeUndefined();
  expect(goalOf(thread(set, { fresh: true }))).toBeUndefined();
  expect(goalOf(thread([...set, reply(4, { fresh: true })]))).toBeUndefined();
  expect(goalOf(thread(set, { provider: "claude" }))).toBeUndefined();
  expect(goalOf(thread([]))).toBeUndefined();
});

test("a fork does not pursue the goal of the thread it came from", () => {
  const messages = [reply(1, { goal: goal("active") }), reply(9)];
  expect(goalOf(thread(messages, { parent: "p", createdAt: 5 }))).toBeUndefined();
});
