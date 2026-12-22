export const snoozeDays = [
  "today",
  "tomorrow",
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const;
export type SnoozeDay = (typeof snoozeDays)[number];
export type SnoozePreset =
  { kind: "after"; minutes: number } | { kind: "at"; day: SnoozeDay; time: string };
export const maxSnoozePresets = 8;
export const maxSnoozeMinutes = 43200;

export function validSnoozePresets(value: unknown): value is SnoozePreset[] {
  return (
    Array.isArray(value) &&
    value.length <= maxSnoozePresets &&
    value.every((item: Partial<Record<"kind" | "minutes" | "day" | "time", unknown>> | null) => {
      if (!item || typeof item !== "object") return false;
      const keys = Object.keys(item).sort().join();
      if (item.kind === "after")
        return (
          keys === "kind,minutes" &&
          Number.isInteger(item.minutes) &&
          (item.minutes as number) >= 1 &&
          (item.minutes as number) <= maxSnoozeMinutes
        );
      return (
        item.kind === "at" &&
        keys === "day,kind,time" &&
        (snoozeDays as readonly unknown[]).includes(item.day) &&
        typeof item.time === "string" &&
        /^([01]\d|2[0-3]):[0-5]\d$/.test(item.time)
      );
    })
  );
}

const count = (amount: number, unit: string) => `In ${amount} ${unit}${amount === 1 ? "" : "s"}`;
function durationLabel(minutes: number) {
  if (minutes % 1440 === 0) return count(minutes / 1440, "day");
  if (minutes % 60 === 0) return count(minutes / 60, "hour");
  return count(minutes, "minute");
}

/** When a preset wakes a thread, or undefined once its time today has passed. */
export function resolveSnooze(preset: SnoozePreset, now: Date) {
  if (preset.kind === "after")
    return { label: durationLabel(preset.minutes), time: +now + preset.minutes * 60000 };
  const { day, time } = preset;
  const [hour, minute] = time.split(":").map(Number);
  const weekday = snoozeDays.indexOf(day) - 1;
  // A weekday always means the next one after today.
  const offset = day === "today" ? 0 : day === "tomorrow" ? 1 : (weekday - now.getDay() + 7) % 7 || 7;
  const until = +new Date(now.getFullYear(), now.getMonth(), now.getDate() + offset, hour, minute);
  if (until <= +now) return;
  const label =
    day === "today"
      ? hour >= 17
        ? "This evening"
        : "Later today"
      : day === "tomorrow"
        ? "Tomorrow"
        : day === "monday"
          ? "Next week"
          : day[0].toUpperCase() + day.slice(1);
  return { label, time: until };
}

/** The snooze menu: soonest first, one entry per wake time. */
export function snoozeOptions(now: Date, presets: SnoozePreset[], clock: (time: number) => string) {
  const items = presets
    .flatMap((preset) => resolveSnooze(preset, now) ?? [])
    .sort((a, b) => a.time - b.time)
    .filter((item, i, all) => item.time !== all[i - 1]?.time);
  return items.map(({ label, time }): [string, number] => [
    items.filter((other) => other.label === label).length > 1 ? label + " " + clock(time) : label,
    time,
  ]);
}
