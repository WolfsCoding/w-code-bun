import { expect, test } from "bun:test";
import type { AgentTurn } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { withLink, withTurn } from "./agentEvents";

const thread = { ...createThread("codex", { project: "orbit" }), id: "t", settled: true };
const turn: AgentTurn = {
  id: "turn",
  thread: "t",
  workspace: "orbit",
  provider: "codex",
  access: "auto",
  userText: "Go on",
  started: 5,
  from: "Planner",
};

test("an agent's message brings a settled thread back and is added once", () => {
  const next = withTurn(thread, turn);
  expect(next).toMatchObject({ settled: false, updated: 5 });
  expect(next.messages).toMatchObject([
    { role: "user", text: "Go on", from: "Planner" },
    { role: "assistant", text: "" },
  ]);
  expect(withTurn(next, turn)).toBe(next);
});

test("a message the journal already restored only learns its sender", () => {
  const messages = [
    { role: "user" as const, turnId: "turn", text: "Go on" },
    { role: "assistant" as const, turnId: "turn", text: "Done", finishedAt: 9 },
  ];
  const next = withTurn({ ...thread, messages }, turn);
  expect(next.messages).toEqual([{ ...messages[0], from: "Planner" }, messages[1]]);
});

test("a link goes to its own thread once", () => {
  const issue = { repository: "northstar/orbit", number: 7, title: "Accents", url: "" };
  const linked = withLink(thread, { thread: "t", issue });
  expect(linked.issues).toEqual([issue]);
  expect(withLink(linked, { thread: "t", issue })).toBe(linked);
  expect(withLink(thread, { thread: "other", issue })).toBe(thread);
});
