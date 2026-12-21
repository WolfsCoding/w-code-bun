import { expect, test } from "bun:test";
import { workDuration } from "./work";

test("legacy or invalid timing cannot produce a duration", () => {
  const message = { role: "assistant", text: "Done" } as const;
  expect(workDuration(message)).toBeUndefined();
  expect(workDuration({ ...message, createdAt: 123 })).toBeUndefined();
  expect(workDuration({ ...message, finishedAt: 123 })).toBeUndefined();
  expect(workDuration({ ...message, createdAt: 123, finishedAt: 120 })).toBeUndefined();
  expect(workDuration({ ...message, createdAt: NaN, finishedAt: 120 })).toBeUndefined();
});

test("completed work uses W Code duration units and precision", () => {
  for (const [ms, label] of [
    [0, "1ms"],
    [345, "345ms"],
    [1000, "1.0s"],
    [9949, "9.9s"],
    [9950, "10s"],
    [59999, "1m"],
    [3605000, "1h 5s"],
  ] as const) {
    expect(workDuration({ role: "assistant", text: "Done", createdAt: 100, finishedAt: 100 + ms })).toBe(
      label,
    );
  }
});
