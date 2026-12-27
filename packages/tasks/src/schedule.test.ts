import { expect, test } from "bun:test";
import { due, nextRun, parseSchedule, sameSchedule, wallTime, type Schedule } from "./schedule";

const at = (iso: string) => Date.parse(iso);
const iso = (time: number | null) => (time === null ? null : new Date(time).toISOString());
const nine = { hour: 9, minute: 0 };
const NY = "America/New_York";

test("a weekly schedule skips to its next weekday", () => {
  // Friday 10:00 in Los Angeles. The next weekday run is Monday 09:00.
  const next = nextRun(
    { kind: "weekly", time: nine, days: [1, 2, 3, 4, 5] },
    at("2026-07-03T17:00:00Z"),
    "America/Los_Angeles",
  );
  expect(iso(next)).toBe("2026-07-06T16:00:00.000Z");
});

test("a daily run keeps its wall-clock time when clocks change", () => {
  const daily: Schedule = { kind: "daily", time: nine };
  expect(iso(nextRun(daily, at("2026-03-07T23:30:00Z"), NY))).toBe("2026-03-08T13:00:00.000Z");
  expect(iso(nextRun(daily, at("2026-10-31T23:30:00Z"), NY))).toBe("2026-11-01T14:00:00.000Z");
});

test("a run in the hour clocks skip moves on by that hour", () => {
  // 02:30 does not exist in New York on 8 March 2026. The run is at 03:30 local.
  const next = nextRun({ kind: "daily", time: { hour: 2, minute: 30 } }, at("2026-03-08T05:00:00Z"), NY);
  expect(iso(next)).toBe("2026-03-08T07:30:00.000Z");
  expect(iso(nextRun({ kind: "daily", time: { hour: 2, minute: 30 } }, next!, NY))).toBe(
    "2026-03-09T06:30:00.000Z",
  );
});

test("a run in the hour clocks repeat happens once", () => {
  const sunday: Schedule = { kind: "weekly", time: { hour: 1, minute: 30 }, days: [0] };
  expect(iso(nextRun(sunday, at("2026-11-01T05:00:00Z"), NY))).toBe("2026-11-01T05:30:00.000Z");
  expect(iso(nextRun(sunday, at("2026-11-01T05:31:00Z"), NY))).toBe("2026-11-08T06:30:00.000Z");
  expect(iso(nextRun(sunday, at("2026-11-01T06:00:00Z"), NY))).toBe("2026-11-08T06:30:00.000Z");
});

test("a Saturday run is kept when a clock change skips the starting wall hour", () => {
  // Friday 23:30 in Nuuk, where the clock jumps from Saturday 23:00 to Sunday.
  const next = nextRun(
    { kind: "weekly", time: nine, days: [6] },
    at("2026-03-28T01:30:00Z"),
    "America/Nuuk",
  );
  expect(iso(next)).toBe("2026-03-28T11:00:00.000Z");
});

test("an interval counts elapsed time across a clock change", () => {
  const twoHours: Schedule = { kind: "interval", minutes: 120 };
  expect(iso(nextRun(twoHours, at("2026-03-08T06:30:00Z"), NY))).toBe("2026-03-08T08:30:00.000Z");
  expect(iso(nextRun(twoHours, at("2026-11-01T05:30:00Z"), NY))).toBe("2026-11-01T07:30:00.000Z");
});

test("a late interval runs once and returns to its rhythm", () => {
  const hourly: Schedule = { kind: "interval", minutes: 60 };
  const saved = at("2026-07-01T08:00:00Z");
  expect(due(hourly, saved, at("2026-07-01T08:59:00Z"), "UTC")).toEqual({
    kind: "wait",
    next: at("2026-07-01T09:00:00Z"),
  });
  // Two seconds late, the next run is still on the hour.
  expect(due(hourly, saved, at("2026-07-01T09:00:02Z"), "UTC")).toEqual({
    kind: "run",
    slot: at("2026-07-01T09:00:00Z"),
    cursor: at("2026-07-01T09:00:00Z"),
  });
  // Hours late, the runs in between are not made up.
  const late = due(hourly, saved, at("2026-07-01T11:30:00Z"), "UTC");
  expect(late).toEqual({
    kind: "run",
    slot: at("2026-07-01T09:00:00Z"),
    cursor: at("2026-07-01T11:00:00Z"),
  });
  expect(due(hourly, at("2026-07-01T11:00:00Z"), at("2026-07-01T11:30:00Z"), "UTC")).toEqual({
    kind: "wait",
    next: at("2026-07-01T12:00:00Z"),
  });
});

test("a daily run more than ten minutes late is missed, and a later one on time still runs", () => {
  const daily: Schedule = { kind: "daily", time: nine };
  const saved = at("2026-07-01T08:00:00Z");
  expect(due(daily, saved, at("2026-07-01T09:10:00Z"), "UTC")).toEqual({
    kind: "run",
    slot: at("2026-07-01T09:00:00Z"),
    cursor: at("2026-07-01T09:10:00Z"),
  });
  const back = at("2026-07-01T09:30:00Z");
  expect(due(daily, saved, back, "UTC")).toEqual({
    kind: "missed",
    slot: at("2026-07-01T09:00:00Z"),
    cursor: back,
  });
  expect(due(daily, back, back, "UTC")).toEqual({ kind: "wait", next: at("2026-07-02T09:00:00Z") });
  // Closed across the next run too, and back five minutes into the one after.
  const later = at("2026-07-03T09:05:00Z");
  expect(due(daily, back, later, "UTC")).toEqual({
    kind: "run",
    slot: at("2026-07-03T09:00:00Z"),
    cursor: later,
  });
});

test("a one-off whose time passed runs late, then never again", () => {
  const once: Schedule = { kind: "once", at: at("2026-07-01T09:00:00Z") };
  const saved = at("2026-07-01T08:00:00Z");
  const late = due(once, saved, at("2026-07-04T12:00:00Z"), "UTC");
  expect(late).toEqual({ kind: "run", slot: once.at, cursor: once.at });
  expect(due(once, once.at, at("2026-07-04T12:00:01Z"), "UTC")).toEqual({ kind: "wait", next: null });
});

test("a time zone change moves the next run to the new zone without extra runs", () => {
  const daily: Schedule = { kind: "daily", time: nine };
  // It ran at 09:00 in Berlin. The computer then moves to New York.
  const ran = at("2026-07-01T07:00:00Z");
  expect(due(daily, ran, at("2026-07-01T07:30:00Z"), "Europe/Berlin")).toEqual({
    kind: "wait",
    next: at("2026-07-02T07:00:00Z"),
  });
  expect(due(daily, ran, at("2026-07-01T07:30:00Z"), NY)).toEqual({
    kind: "wait",
    next: at("2026-07-01T13:00:00Z"),
  });
  const inNewYork = due(daily, ran, at("2026-07-01T13:00:00Z"), NY);
  expect(inNewYork).toEqual({
    kind: "run",
    slot: at("2026-07-01T13:00:00Z"),
    cursor: at("2026-07-01T13:00:00Z"),
  });
  // Then on to Tokyo, where 09:00 of that day has long passed.
  expect(due(daily, at("2026-07-01T13:00:00Z"), at("2026-07-01T13:01:00Z"), "Asia/Tokyo")).toEqual({
    kind: "wait",
    next: at("2026-07-02T00:00:00Z"),
  });
});

test("a clock set far ahead or back owes at most one run", () => {
  const saved = at("2026-07-01T08:00:00Z");
  const ahead = at("2026-08-15T15:00:00Z");
  const schedules: Schedule[] = [
    { kind: "interval", minutes: 5 },
    { kind: "daily", time: nine },
    { kind: "weekly", time: nine, days: [1, 3] },
    { kind: "once", at: at("2026-07-02T09:00:00Z") },
  ];
  for (const schedule of schedules) {
    const first = due(schedule, saved, ahead, "UTC");
    expect(first.kind).not.toBe("wait");
    if (first.kind === "wait") continue;
    expect(due(schedule, first.cursor, ahead, "UTC").kind).toBe("wait");
    // Set back again, nothing that already ran is owed a second time.
    const back = due(schedule, first.cursor, saved, "UTC");
    expect(back.kind).toBe("wait");
    if (back.kind === "wait" && back.next !== null) expect(back.next).toBeGreaterThan(first.slot);
  }
});

test("wall times resolve in the zone given", () => {
  const noon = { year: 2026, month: 7, day: 1, hour: 12, minute: 0 };
  expect(iso(wallTime(noon, "UTC"))).toBe("2026-07-01T12:00:00.000Z");
  expect(iso(wallTime(noon, "Asia/Kolkata"))).toBe("2026-07-01T06:30:00.000Z");
  expect(iso(wallTime(noon, NY))).toBe("2026-07-01T16:00:00.000Z");
});

test("only a whole schedule of one kind is accepted", () => {
  expect(parseSchedule({ kind: "weekly", time: nine, days: [5, 1, 5] })).toEqual({
    kind: "weekly",
    time: nine,
    days: [1, 5],
  });
  expect(parseSchedule({ kind: "interval", minutes: 1.5 })).toEqual({ kind: "interval", minutes: 1.5 });
  expect(parseSchedule({ kind: "interval", minutes: 30, at: 5 })).toEqual({
    kind: "interval",
    minutes: 30,
  });
  for (const bad of [
    null,
    "daily",
    { kind: "interval", minutes: 0 },
    { kind: "interval", minutes: 0.5 },
    { kind: "once", at: "tomorrow" },
    { kind: "daily", time: { hour: 24, minute: 0 } },
    { kind: "daily", time: "09:00" },
    { kind: "weekly", time: nine, days: [] },
    { kind: "weekly", time: nine, days: [7] },
    { kind: "monthly", time: nine },
    { kind: "issues" },
    { kind: "pulls", perHour: 5, filters: [{ path: "title", op: "exists" }] },
  ])
    expect(parseSchedule(bad)).toBeUndefined();
  expect(
    sameSchedule(
      parseSchedule({ kind: "weekly", days: [3, 1], time: nine })!,
      parseSchedule({ time: nine, kind: "weekly", days: [1, 3, 3] })!,
    ),
  ).toBeTrue();
  expect(
    sameSchedule({ kind: "daily", time: nine }, { kind: "daily", time: { hour: 9, minute: 30 } }),
  ).toBeFalse();
});
