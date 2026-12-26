import type { Thread } from "@w-code/contracts";

const weeks = 53;
export type Day = {
  date: Date;
  count: number;
  /** 0 without messages, up to 4 for the busiest quarter of the days that have some. */
  level: number;
};

/** Whether both lists give the same graph. A reply that streams in changes no message count. */
export const sameActivity = (before: readonly Thread[], after: readonly Thread[]) =>
  before.length === after.length &&
  before.every(
    ({ id, messages }, i) => id === after[i].id && messages.length === after[i].messages.length,
  );

/** The messages sent on each day of the past year, in weeks from Sunday. The newest week is first. */
export function activity(threads: readonly Thread[], now: number) {
  const counts = new Map<string, number>();
  // A fork starts with a copy of its parent's messages.
  const seen = new Set<string | number>();
  for (const { messages } of threads)
    for (const { role, turnId, createdAt } of messages) {
      if (role !== "user" || !createdAt || seen.has(turnId ?? createdAt)) continue;
      seen.add(turnId ?? createdAt);
      const day = new Date(createdAt).toDateString();
      counts.set(day, (counts.get(day) ?? 0) + 1);
    }
  const today = new Date(now);
  // Steps in local time, so a day stays a calendar day across a clock change.
  const dayAt = (week: number, weekday: number) =>
    new Date(
      today.getFullYear(),
      today.getMonth(),
      today.getDate() - today.getDay() - week * 7 + weekday,
    );
  const days = Array.from({ length: weeks }, (_, week) =>
    Array.from({ length: week ? 7 : today.getDay() + 1 }, (_, weekday) => {
      const date = dayAt(week, weekday);
      return { date, count: counts.get(date.toDateString()) ?? 0 };
    }),
  );
  const active = days
    .flat()
    .flatMap(({ count }) => count || [])
    .sort((a, b) => a - b);
  const quarters = [0.25, 0.5, 0.75].map((share) => active[Math.floor(active.length * share)]);
  const level = (count: number) => count && 1 + quarters.filter((least) => count >= least).length;
  const since = dayAt(weeks - 1, 0).getTime();
  return {
    total: active.reduce((sum, count) => sum + count, 0),
    /** How many threads have a message from the past year. */
    used: threads.filter(({ messages }) =>
      messages.some(({ role, createdAt = 0 }) => role === "user" && createdAt >= since),
    ).length,
    /** How many weeks ago the first of these messages was sent, counting this week. */
    span: days.findLastIndex((week) => week.some(({ count }) => count)) + 1,
    weeks: days.map((week) => week.map((day): Day => ({ ...day, level: level(day.count) }))),
  };
}
