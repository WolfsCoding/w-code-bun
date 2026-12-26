import { expect, test } from "bun:test";
import type { AgentRequest } from "@w-code/agents";
import type { Thread } from "@w-code/contracts";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { canContinue, type CutTurn } from "./continuations";

const now = Date.UTC(2026, 0, 1);
const thread: Thread = {
  id: "t",
  project: "p",
  provider: "codex",
  access: "approval-required",
  model: "",
  title: "Thread",
  messages: [],
  tabs: [],
  active: "",
  pinned: false,
  settled: false,
  updated: now,
  createdAt: now,
  draft: "",
  sessionId: "s",
};
const cut: CutTurn = {
  thread: "t",
  id: "turn",
  provider: "codex",
  access: "approval-required",
  userText: "Fix it",
  session: "s",
  events: [
    { type: "session", value: "s" },
    { type: "status", value: "running" },
  ],
  turns: [{ id: "turn", userText: "Fix it", started: now }],
};
const goesOn = (turn: Partial<CutTurn>, changes: Partial<Thread> = {}) =>
  canContinue({ ...cut, ...turn }, { ...thread, ...changes }, now);

test("a turn cut short goes on in its own session", () => {
  expect(goesOn({})).toBeTrue();
  expect(goesOn({ session: null })).toBeFalse();
  expect(goesOn({}, { sessionId: "other" })).toBeFalse();
  expect(goesOn({}, { provider: "claude" })).toBeFalse();
  expect(goesOn({ events: [{ type: "session", value: "s" }] })).toBeFalse();
});
test("a thread the user put away or moved on from stays where it is", () => {
  expect(goesOn({}, { settled: true })).toBeFalse();
  expect(goesOn({}, { archivedAt: now })).toBeFalse();
  expect(goesOn({}, { snoozedUntil: now + 1 })).toBeFalse();
  expect(goesOn({}, { snoozedUntil: now - 1 })).toBeTrue();
  expect(goesOn({}, { fresh: true })).toBeFalse();
  expect(goesOn({ turns: [{ id: "later", userText: "Next", started: now }, ...cut.turns] })).toBeFalse();
  expect(goesOn({ userText: "/compact" })).toBeFalse();
});
test("a turn that waited for the user does not go on without the answer", () => {
  const request: AgentRequest = { id: "r", name: "Bash", detail: "bun test" };
  const asked = [...cut.events, { type: "approval" as const, value: request }];
  expect(goesOn({ events: asked })).toBeFalse();
  expect(goesOn({ events: [...asked, { type: "resolved", value: "r" }] })).toBeTrue();
});
test("a thread that is cut short again and again stops going on by itself", () => {
  const turns = (count: number, started: number) => [
    ...Array.from({ length: count }, (_, i) => ({
      id: i ? "earlier-" + i : "turn",
      userText: CONTINUE_PROMPT,
      started,
    })),
    { id: "first", userText: "Fix it", started },
  ];
  expect(goesOn({ turns: turns(2, now) })).toBeTrue();
  expect(goesOn({ turns: turns(3, now) })).toBeFalse();
  expect(goesOn({ turns: turns(3, now - 6 * 60000) })).toBeTrue();
});
