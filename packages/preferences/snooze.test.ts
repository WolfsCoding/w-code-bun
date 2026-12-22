import { expect, test } from "bun:test";
import { defaults } from ".";
import { snoozeOptions, validSnoozePresets, type SnoozePreset } from "./snooze";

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
