import { expect, test } from "bun:test";
import type { Message } from "@w-code/contracts";
import { createThread } from "../app/state";
import {
  delegatesOf,
  delegateState,
  nativeSubagents,
  recordedSubagents,
  subagentSummary,
} from "./delegates";

const thread = (id: string, change = {}) => ({
  ...createThread("codex", { project: "p" }),
  id,
  agent: "delegate" as const,
  parent: "a",
  ...change,
});
const user: Message = { role: "user", text: "Go", createdAt: 5 };

test("lists the delegated threads of a thread that are not put away", () => {
  const threads = [
    thread("late", { createdAt: 9 }),
    thread("early", { createdAt: 1 }),
    thread("settled", { settled: true }),
    thread("archived", { archivedAt: 3 }),
    thread("other", { parent: "b" }),
    thread("fork", { agent: undefined }),
  ];
  expect(delegatesOf(threads, "a").map((t) => t.id)).toEqual(["early", "late"]);
});

test("shows the agents of the latest turn only", () => {
  const subagent = { title: "Look", started: 1, steps: [] };
  const answer: Message = {
    role: "assistant",
    text: "",
    steps: [
      { id: "1", name: "Read", status: "completed" },
      { id: "2", name: "Agent", status: "running", subagent },
    ],
  };
  expect(nativeSubagents({ messages: [user, answer] }).map((step) => step.id)).toEqual(["2"]);
  expect(nativeSubagents({ messages: [user, answer, user] })).toEqual([]);
});

test("the details card retains native agents by turn, excluding the parent's history", () => {
  const answer = (turnId: string, createdAt: number): Message => ({
    role: "assistant",
    turnId,
    createdAt,
    text: "",
    steps: [
      {
        id: "reader",
        name: "Agent",
        status: "completed",
        subagent: { title: "Read", started: createdAt, steps: [] },
      },
    ],
  });
  const child = thread("child", {
    createdAt: 4,
    messages: [answer("parent", 1), user, answer("first", 6), user, answer("second", 9), user],
  });
  expect(recordedSubagents(child).map(({ id, turn }) => [id, turn])).toEqual([
    ["reader", "first"],
    ["reader", "second"],
  ]);
});

test("tells how a delegated thread is doing", () => {
  const answer: Message = { role: "assistant", text: "Done", createdAt: 10, finishedAt: 30 };
  const failed: Message = { role: "error", text: "No model" };
  const stopped: Message = { role: "error", text: "Stopped", stoppedByUser: true };
  expect(delegateState({ messages: [user, answer] }, true)).toEqual({
    state: "running",
    started: 10,
    finished: undefined,
  });
  expect(delegateState({ messages: [user, answer] }, false)).toEqual({
    state: "completed",
    started: 10,
    finished: 30,
  });
  expect(delegateState({ messages: [user, failed] }, false).state).toBe("failed");
  expect(delegateState({ messages: [user, answer, stopped] }, false).state).toBe("interrupted");
  expect(subagentSummary(["running", "completed", "waiting", "running"])).toBe(
    "1 waiting for you, 2 working, 1 done",
  );
});
