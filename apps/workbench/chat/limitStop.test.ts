import { expect, test } from "bun:test";
import type { Message } from "../../../packages/protocol";
import { afterLimit, limitStop, resumeTime } from "./limitStop";

const stoppedAt = Date.UTC(2026, 0, 1);
const reset = stoppedAt + 3_600_000;
const stopped = (resetsAt?: number): Message => ({
  role: "error",
  text: "Usage limit reached",
  createdAt: stoppedAt,
  limit: { window: "5-hour", resetsAt },
});
const thread = { messages: [stopped(reset)], sessionId: "s", settled: false, resumeAtReset: true };

test("a limit counts while it is the last thing in a session that can go on", () => {
  expect(limitStop(thread)).toEqual({ window: "5-hour", resetsAt: reset });
  expect(limitStop({ ...thread, sessionId: undefined })).toBeUndefined();
  expect(limitStop({ ...thread, fresh: true })).toBeUndefined();
  expect(
    limitStop({ ...thread, messages: [stopped(reset), { role: "user", text: "Again" }] }),
  ).toBeUndefined();
  expect(limitStop({ ...thread, messages: [{ role: "error", text: "Broken" }] })).toBeUndefined();
});
test("a thread goes on a little after the reset, and not before its snooze ends", () => {
  expect(resumeTime(thread)).toBe(reset + 10_000);
  expect(resumeTime({ ...thread, snoozedUntil: reset - 1 })).toBe(reset + 10_000);
  expect(resumeTime({ ...thread, snoozedUntil: reset + 60_000 })).toBe(reset + 60_000);
  expect(resumeTime({ ...thread, resumeAtReset: false })).toBeUndefined();
  expect(resumeTime({ ...thread, settled: true })).toBeUndefined();
  expect(resumeTime({ ...thread, archivedAt: stoppedAt })).toBeUndefined();
});
test("a limit snoozes its thread until the reset, unless the reset is unknown or over", () => {
  const on = { resumeAfterLimits: true, snoozeAfterLimits: true };
  expect(afterLimit({ resetsAt: reset }, on, stoppedAt)).toEqual({
    resumeAtReset: true,
    snoozedUntil: reset,
  });
  expect(afterLimit({}, on, stoppedAt)).toEqual({ resumeAtReset: true });
  expect(afterLimit({ resetsAt: stoppedAt }, on, stoppedAt)).toEqual({ resumeAtReset: true });
  const off = { resumeAfterLimits: false, snoozeAfterLimits: false };
  expect(afterLimit({ resetsAt: reset }, off, stoppedAt)).toEqual({ resumeAtReset: false });
});
test("a reset that was over when the thread stopped starts nothing", () => {
  const messages = [stopped(stoppedAt)];
  expect(limitStop({ ...thread, messages })).toEqual({ window: "5-hour", resetsAt: undefined });
  expect(resumeTime({ ...thread, messages })).toBeUndefined();
  expect(resumeTime({ ...thread, messages: [stopped()] })).toBeUndefined();
});
