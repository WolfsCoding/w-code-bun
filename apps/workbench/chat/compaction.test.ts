import { expect, test } from "bun:test";
import type { Message, Thread } from "../../../packages/protocol";
import { isCompact, staleContext } from "./compaction";

const minute = 60_000;
const reply = (used: number, cache?: number): Message => ({
  role: "assistant",
  text: "",
  context: { used, cache },
  finishedAt: 1000,
});
const of = (more: Partial<Thread>) =>
  staleContext({ provider: "claude", sessionId: "s", messages: [reply(229_000)], ...more });

test("a long Claude conversation is stale once its cache has expired", () => {
  expect(of({})).toEqual({ tokens: "229K", at: 1000 + 70 * minute });
  expect(of({ messages: [reply(229_000, 5 * minute)] })?.at).toBe(1000 + 5 * minute);
  expect(of({ messages: [reply(199_999)] })).toBeUndefined();
  expect(of({ messages: [reply(900_000), reply(20_000)] })).toBeUndefined();
});

test("only a session the next message goes on in is offered", () => {
  expect(of({ provider: "codex" })).toBeUndefined();
  expect(of({ sessionId: undefined })).toBeUndefined();
  expect(of({ fresh: true })).toBeUndefined();
  const cleared: Message = { role: "user", text: "New", fresh: true };
  expect(of({ messages: [reply(229_000), cleared] })).toBeUndefined();
  expect(of({ messages: [{ ...reply(229_000), finishedAt: undefined }] })).toBeUndefined();
});

test("a typed /compact needs no other one before it", () => {
  expect(["/compact", " /Compact keep the plan"].every(isCompact)).toBe(true);
  expect(["/compactor", "Explain /compact"].some(isCompact)).toBe(false);
});
