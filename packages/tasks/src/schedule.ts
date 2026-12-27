// Browser-safe: the workbench imports this file directly.
// The model follows T3 Code's scheduledTasks/Schedule.ts.

import { isKey, maxFilters, parseFilter, type WebhookFilter } from "./template";

/** A wall-clock time in the user's time zone. */
export type TimeOfDay = { hour: number; minute: number };
/** Where a request carries the HMAC-SHA256 of its body, and how it is written there. */
export type WebhookSignature = { header: string; encoding: "hex" | "base64"; prefix: string };
/** What starts a scheduled task. Weekdays count from Sunday as 0. */
export type Schedule =
  | { kind: "once"; at: number }
  | { kind: "interval"; minutes: number }
  | { kind: "daily"; time: TimeOfDay }
  | { kind: "weekly"; time: TimeOfDay; days: number[] }
  /** Requests to an address of its own start it, up to `perHour` runs. */
  | {
      kind: "webhook";
      perHour: number;
      /** All of them have to hold. */
      filters?: WebhookFilter[];
      signature?: WebhookSignature;
      /** A template such as `{{headers.x-github-delivery}}`. Requests that fill it alike start one run. */
      duplicateKey?: string;
      coalesceKey?: string;
      coalesceWindowSeconds?: number;
      maxDeliveryAgeMinutes?: number;
    }
  | OpenedSchedule
  /** Only the user starts it. */
  | { kind: "manual" };
/** Each new issue or pull request of the project starts it, up to `perHour` runs. */
export type OpenedSchedule = { kind: "issues" | "pulls"; perHour: number; filters?: WebhookFilter[] };

export const maxDeliveryAge = 1440;
export const maxPerHour = 60;
export const minIntervalMinutes = 1;
export const maxIntervalMinutes = 525600;
/** A daily or weekly run that is later than this was missed and is not made up. */
export const graceMs = 10 * 60000;

const MINUTE = 60000;
const DAY = 86400000;
const whole = (value: unknown, min: number, max: number): value is number =>
  Number.isInteger(value) && (value as number) >= min && (value as number) <= max;

function parseTime(value: unknown): TimeOfDay | undefined {
  const { hour, minute } = (value ?? {}) as Partial<Record<keyof TimeOfDay, unknown>>;
  return whole(hour, 0, 23) && whole(minute, 0, 59) ? { hour, minute } : undefined;
}
function parseSignature(value: unknown): WebhookSignature | undefined {
  const { header, encoding, prefix = "" } = (value ?? {}) as Record<string, unknown>;
  if (typeof header !== "string" || !/^[\w-]{1,100}$/.test(header)) return;
  if (typeof prefix !== "string" || prefix.length > 50) return;
  return encoding === "hex" || encoding === "base64" ? { header, encoding, prefix } : undefined;
}
function parseLimits(input: Record<string, unknown>) {
  const { perHour, only, filters = only === undefined ? [] : [only] } = input;
  if (!whole(perHour, 1, maxPerHour) || !Array.isArray(filters) || filters.length > maxFilters) return;
  const parsed = filters.flatMap((filter) => parseFilter(filter) ?? []);
  if (parsed.length < filters.length) return;
  return { perHour, ...(parsed.length && { filters: parsed }) };
}
function parseWebhook(input: Record<string, unknown>): Schedule | undefined {
  const limits = parseLimits(input);
  const { duplicateKey, coalesceKey, coalesceWindowSeconds, maxDeliveryAgeMinutes } = input;
  if (coalesceKey !== undefined && (typeof coalesceKey !== "string" || !isKey(coalesceKey))) return;
  if (coalesceWindowSeconds !== undefined && !whole(coalesceWindowSeconds, 10, 3600)) return;
  if (maxDeliveryAgeMinutes !== undefined && !whole(maxDeliveryAgeMinutes, 1, maxDeliveryAge)) return;
  const signature = parseSignature(input.signature);
  if (!limits || (input.signature !== undefined && !signature)) return;
  if (duplicateKey !== undefined && (typeof duplicateKey !== "string" || !isKey(duplicateKey))) return;
  return {
    ...{ kind: "webhook", ...limits },
    ...(signature && { signature }),
    ...(coalesceKey !== undefined && { coalesceKey }),
    ...(coalesceWindowSeconds !== undefined && { coalesceWindowSeconds }),
    ...(maxDeliveryAgeMinutes !== undefined && { maxDeliveryAgeMinutes }),
    ...(duplicateKey !== undefined && { duplicateKey }),
  };
}
/** The schedule in `value`, with its weekdays in order. Undefined when it is not one. */
export function parseSchedule(value: unknown): Schedule | undefined {
  if (!value || typeof value !== "object") return;
  const { kind, at, minutes, time, days } = value as Record<string, unknown>;
  if (kind === "once") return whole(at, 0, 8.64e15) ? { kind, at } : undefined;
  if (kind === "interval")
    return typeof minutes === "number" && minutes >= minIntervalMinutes && minutes <= maxIntervalMinutes
      ? { kind, minutes: Math.round(minutes * MINUTE) / MINUTE }
      : undefined;
  if (kind === "manual") return { kind };
  if (kind === "webhook") return parseWebhook(value as Record<string, unknown>);
  if (kind === "issues" || kind === "pulls") {
    const limits = parseLimits(value as Record<string, unknown>);
    return limits && { kind, ...limits };
  }
  const parsed = parseTime(time);
  if (!parsed) return;
  if (kind === "daily") return { kind, time: parsed };
  if (kind !== "weekly" || !Array.isArray(days) || !days.length) return;
  if (!days.every((day) => whole(day, 0, 6))) return;
  return { kind, time: parsed, days: [...new Set<number>(days)].sort((a, b) => a - b) };
}
type Kind = Pick<Schedule, "kind">;
export const onOpened = <T extends Kind>(schedule: T): schedule is T & Pick<OpenedSchedule, "kind"> =>
  schedule.kind === "issues" || schedule.kind === "pulls";
/** Whether time starts its runs, rather than the user or something that happened. */
export const onClock = (schedule: Kind) =>
  schedule.kind !== "webhook" && schedule.kind !== "manual" && !onOpened(schedule);
/** Whether two parsed schedules ask for the same runs. */
export const sameSchedule = (a: Schedule, b: Schedule) => JSON.stringify(a) === JSON.stringify(b);

type Wall = TimeOfDay & { year: number; month: number; day: number };
const formats = new Map<string, Intl.DateTimeFormat>();
/** What the clocks in `zone` show at `time`. */
export function wallClock(time: number, zone: string): Wall & { second: number } {
  let format = formats.get(zone);
  if (!format) {
    format = new Intl.DateTimeFormat("en-US", {
      timeZone: zone,
      hourCycle: "h23",
      year: "numeric",
      month: "numeric",
      day: "numeric",
      hour: "numeric",
      minute: "numeric",
      second: "numeric",
    });
    formats.set(zone, format);
  }
  const parts = Object.fromEntries(format.formatToParts(time).map((part) => [part.type, +part.value]));
  const { year, month, day, hour, minute, second } = parts;
  return { year, month, day, hour, minute, second };
}
function offsetAt(time: number, zone: string) {
  const { year, month, day, hour, minute, second } = wallClock(time, zone);
  return Date.UTC(year, month - 1, day, hour, minute, second) - Math.floor(time / 1000) * 1000;
}
/**
 * The moment the clocks in `zone` show `wall`. An hour that repeats when clocks go back counts
 * the first time. A time that clocks skip when they go forward moves on by the skipped hour.
 */
export function wallTime(wall: Wall, zone: string) {
  const naive = Date.UTC(wall.year, wall.month - 1, wall.day, wall.hour, wall.minute);
  const before = offsetAt(naive - DAY, zone);
  const real = [naive - before, naive - offsetAt(naive + DAY, zone)].filter(
    (time) => offsetAt(time, zone) === naive - time,
  );
  return real.length ? Math.min(...real) : naive - before;
}

/**
 * The first run after `after`, or null when there is none. An interval counts elapsed time
 * from `after`. Daily and weekly runs keep their wall-clock time across clock changes.
 */
export function nextRun(schedule: Schedule, after: number, zone: string): number | null {
  if (schedule.kind === "once") return schedule.at > after ? schedule.at : null;
  if (schedule.kind === "interval") return after + Math.round(schedule.minutes * MINUTE);
  if (schedule.kind === "webhook" || schedule.kind === "manual" || onOpened(schedule)) return null;
  const from = wallClock(after, zone);
  for (let offset = 0; offset <= 7; offset++) {
    const date = new Date(Date.UTC(from.year, from.month - 1, from.day + offset));
    if (schedule.kind === "weekly" && !schedule.days.includes(date.getUTCDay())) continue;
    const time = wallTime(
      {
        year: date.getUTCFullYear(),
        month: date.getUTCMonth() + 1,
        day: date.getUTCDate(),
        ...schedule.time,
      },
      zone,
    );
    if (time > after) return time;
  }
  return null;
}

export type Due =
  | { kind: "wait"; next: number | null }
  /** `slot` is the run the schedule asked for. `cursor` settles the schedule once it is handled. */
  | { kind: "run" | "missed"; slot: number; cursor: number };
/**
 * What a schedule owes at `now`. `cursor` is the time up to which it is settled: when the task
 * was saved or switched on, or its last handled run. However long the app was closed and
 * whatever the clock did, one call owes at most one run:
 * - a one-off whose time passed runs late,
 * - an interval runs once and goes back to its rhythm, without the runs in between,
 * - a daily or weekly run more than ten minutes late is missed, unless a later one is on time.
 */
export function due(schedule: Schedule, cursor: number, now: number, zone: string): Due {
  const next = nextRun(schedule, cursor, zone);
  if (next === null || next > now) return { kind: "wait", next };
  if (schedule.kind === "once") return { kind: "run", slot: next, cursor: next };
  if (schedule.kind === "interval") {
    const every = Math.round(schedule.minutes * MINUTE);
    return { kind: "run", slot: next, cursor: next + Math.floor((now - next) / every) * every };
  }
  if (now - next <= graceMs) return { kind: "run", slot: next, cursor: now };
  const onTime = nextRun(schedule, now - graceMs - 1, zone);
  return onTime !== null && onTime <= now
    ? { kind: "run", slot: onTime, cursor: now }
    : { kind: "missed", slot: next, cursor: now };
}
