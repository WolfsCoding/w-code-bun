import { expect, test } from "bun:test";
import type { Message, Thread } from "../../../packages/protocol";
import { createThread } from "../app/state";
import { handoffs, switchTo, type Ran } from "./switches";

const codex: Ran = { provider: "codex", model: "gpt" };
const claude: Ran = { provider: "claude", model: "opus" };
const work: Ran = { provider: "claude", account: "work", model: "opus" };
const sent = (turnId: string, ran: Ran | undefined, more: Partial<Message> = {}): Message[] => [
  { role: "user", text: turnId, turnId, ...(ran ? { ran } : {}), ...more },
  { role: "assistant", text: "ok", turnId },
];
const thread = (more: Partial<Thread>): Thread => ({
  ...createThread("codex", { project: "p" }),
  ...more,
});
const pick = (from: Thread, to: Ran): Thread => ({
  ...from,
  ...to,
  account: to.account,
  ...switchTo(from, to),
});

test("another model of the same account keeps the session", () => {
  expect(switchTo(thread({ sessionId: "s" }), { provider: "codex" })).toEqual({});
});

test("going back before anything was sent takes the session up again", () => {
  const start = thread({ sessionId: "s", resumeSessionAt: "m", messages: sent("1", codex) });
  const away = pick(start, claude);
  expect(away.sessionId).toBeUndefined();
  expect(away.resumeSessionAt).toBeUndefined();
  expect(pick(pick(away, work), codex)).toMatchObject({ sessionId: "s", resumeSessionAt: "m" });
});

test("a session that missed a turn, or holds a removed one, is not taken up", () => {
  const start = thread({ sessionId: "s", messages: [...sent("1", codex), ...sent("2", codex)] });
  const away = pick(start, claude);
  const later = { ...away, messages: [...away.messages, ...sent("3", claude)] };
  expect(pick({ ...later, sessionId: "c" }, codex).sessionId).toBeUndefined();
  expect(pick({ ...away, messages: sent("1", codex) }, codex).sessionId).toBeUndefined();
});

test("a handoff is marked where the account changed, unless the message began a new session", () => {
  const messages = [
    ...sent("0", undefined),
    ...sent("1", codex),
    ...sent("2", { ...codex, model: "other" }),
    ...sent("3", claude),
    ...sent("4", work),
    ...sent("5", codex, { fresh: true }),
  ];
  const { at, pending } = handoffs(thread({ messages }));
  expect([...at]).toEqual([
    [6, { ...codex, model: "other" }],
    [8, claude],
  ]);
  expect(pending).toBeUndefined();
  expect(handoffs(thread({ messages, ...claude })).pending).toEqual(codex);
  expect(handoffs(thread({ messages, ...claude, fresh: true })).pending).toBeUndefined();
});
