import { expect, test } from "bun:test";
import type { Message } from "../../../packages/protocol";
import { contextOf } from "./context";

const reply = (context?: Message["context"], more: Partial<Message> = {}): Message => ({
  role: "assistant",
  text: "",
  context,
  ...more,
});
const of = (...messages: Message[]) => contextOf({ messages, sessionId: "s" });

test("shows the last reported use against the last known window", () => {
  expect(of(reply())).toBeUndefined();
  expect(of(reply({ used: 84000 }))).toEqual({ label: "84K", tip: "Context: 84,000 tokens used" });
  expect(of(reply({ used: 50000, window: 200000 }), reply({ used: 84000 }), reply())).toEqual({
    percent: 42,
    label: "42%",
    tip: "Context: 42% used · 84,000 of 200,000 tokens",
    level: undefined,
  });
  const level = (used: number) => of(reply({ used, window: 100 }))?.level;
  expect([79, 80, 90, 120].map(level)).toEqual([undefined, "high", "full", "full"]);
});

test("says nothing of a session the next message will not use", () => {
  const messages = [reply({ used: 10, window: 100 })];
  expect(contextOf({ messages })).toBeUndefined();
  expect(contextOf({ messages, sessionId: "s", fresh: true })).toBeUndefined();
  expect(of(...messages, { role: "user", text: "Go", fresh: true })).toBeUndefined();
});
