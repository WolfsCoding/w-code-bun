import { expect, test } from "bun:test";
import { defaults } from ".";
import {
  inputDate,
  snoozeAt,
  snoozeFor,
  snoozeOptions,
  validSnoozePresets,
  type SnoozePreset,
} from "./snooze";

const clock = (time: number) => new Date(time).getHours() + ":00";
const labels = (now: Date, presets: SnoozePreset[] = defaults.snoozePresets) =>
  snoozeOptions(now, presets, clock).map(([label]) => label);

test("the default options are future times, soonest first", () => {
  // A Tuesday morning, then a Sunday evening whose tomorrow is also next Monday.
  expect(labels(new Date(2026, 11, 22, 10))).toEqual([
    "In 1 hour",
    "In 3 hours",
    "This evening",
    "Tomorrow",
    "Next week",
  ]);
  const sunday = new Date(2026, 11, 20, 19);
  expect(labels(sunday)).toEqual(["In 1 hour", "In 3 hours", "Tomorrow"]);
  expect(snoozeOptions(sunday, defaults.snoozePresets, clock).every(([, time]) => time > +sunday)).toBe(
    true,
  );
});

test("a weekday means the next one after today, and equal labels name their time", () => {
  const tuesday = new Date(2026, 11, 22, 8);
  expect(snoozeOptions(tuesday, [{ kind: "at", day: "tuesday", time: "09:00" }], clock)).toEqual([
    ["Tuesday", +new Date(2026, 11, 29, 9)],
  ]);
  expect(
    labels(tuesday, [
      { kind: "at", day: "tomorrow", time: "14:00" },
      { kind: "at", day: "tomorrow", time: "09:00" },
      { kind: "after", minutes: 90 },
      { kind: "after", minutes: 2880 },
    ]),
  ).toEqual(["In 90 minutes", "Tomorrow 9:00", "Tomorrow 14:00", "In 2 days"]);
});

test("only well-formed presets are accepted", () => {
  expect(validSnoozePresets(defaults.snoozePresets)).toBe(true);
  expect(validSnoozePresets([])).toBe(true);
  for (const preset of [
    null,
    { kind: "after", minutes: 0 },
    { kind: "after", minutes: 1.5 },
    { kind: "after", minutes: 5, day: "today" },
    { kind: "at", day: "someday", time: "09:00" },
    { kind: "at", day: "today", time: "24:00" },
  ])
    expect(validSnoozePresets([preset])).toBe(false);
  expect(validSnoozePresets(Array(9).fill({ kind: "after", minutes: 5 }))).toBe(false);
});
test("a custom snooze needs a real time in the future or a positive duration", () => {
  const now = new Date(2026, 9, 6, 12, 30, 20);
  expect(snoozeAt("2026-10-06", "12:31", now)).toBe(+new Date(2026, 9, 6, 12, 31));
  expect(snoozeAt("2026-10-06", "12:30", now)).toBeUndefined();
  expect(snoozeAt("2026-02-30", "09:00", now)).toBeUndefined();
  expect(snoozeAt("", "09:00", now)).toBeUndefined();
  expect(snoozeAt(inputDate(now), "23:00", now)).toBe(+new Date(2026, 9, 6, 23));
  expect(snoozeFor(1.5, 60, now)).toBe(+now + 90 * 60000);
  for (const amount of [0, -1, NaN, Infinity]) expect(snoozeFor(amount, 60, now)).toBeUndefined();
});
