import { expect, test } from "bun:test";
import type { ScheduledTask, TaskList } from "../../../../packages/tasks";
import { nextLabel, lastLabel, readDay, readTime, settingsIn } from "./tasks";

const now = Date.parse("2026-12-24T08:00:00Z");
const task: ScheduledTask = {
  ...{ id: "t", name: "Report", prompt: "Write it", project: "p" },
  ...{ provider: "codex", model: "", access: "full-access", enabled: true },
  schedule: { kind: "daily", time: { hour: 9, minute: 0 } },
  next: now + 2 * 3600_000,
  runs: [],
};
const list: TaskList = { paused: false, zone: "UTC", tasks: [task] };

test("a task says when it runs next, or why it does not", () => {
  const label = (change: Partial<ScheduledTask>, paused = false) =>
    nextLabel({ ...task, ...change }, { ...list, paused }, now);
  expect(label({})).toContain("(in 2 h)");
  expect(label({}, true)).toBe("Paused");
  expect(label({ enabled: false }, true)).toBe("Off");
  expect(label({ next: null, schedule: { kind: "once", at: 1 } })).toBe("No run left");
  expect(label({ next: null, schedule: { kind: "webhook", perHour: 5 } })).toBe(
    "Runs when its URL gets a request",
  );
  expect(lastLabel(task, now)).toBe("");
  const failed = { id: 1, started: now - 3600_000, outcome: "failed", thread: "a" } as const;
  expect(lastLabel({ ...task, runs: [{ ...failed, reason: "No sign-in" }] }, now)).toBe(
    "Last run 1 h ago: Failed: No sign-in",
  );
});
test("saving a task keeps what this phone does not know of", () => {
  const { id: _, next: __, runs: ___, ...rest } = task;
  expect(settingsIn({ ...task, ...{ gate: "test -f go" } })).toEqual({
    ...rest,
    ...{ gate: "test -f go" },
  });
});
test("only real times and days are taken", () => {
  expect(readTime("9:05")).toEqual({ hour: 9, minute: 5 });
  expect(readTime("23.59")).toEqual({ hour: 23, minute: 59 });
  for (const text of ["24:00", "9", "9:5", "12:60", "", "9:05 pm"])
    expect(readTime(text)).toBeUndefined();
  expect(readDay("2028-2-29")).toEqual({ year: 2028, month: 2, day: 29 });
  for (const text of ["2027-02-29", "2026-13-01", "24.12.2026", ""])
    expect(readDay(text)).toBeUndefined();
});
