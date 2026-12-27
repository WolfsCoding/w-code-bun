import type { Preferences } from "@w-code/preferences";

export type TimeFormat = Preferences["timeFormat"];
// Keep the system's clock preference while displaying English time labels.
const systemClock = new Intl.DateTimeFormat(undefined, { hour: "numeric" }).resolvedOptions().hour12;
const hourCycle = { locale: systemClock ? "h12" : "h23", "12-hour": "h12", "24-hour": "h23" } as const;
export function clock(
  time: number | string | Date,
  format: TimeFormat = "locale",
  options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" },
) {
  return new Date(time).toLocaleTimeString("en-US", { ...options, hourCycle: hourCycle[format] });
}
export function dateTime(time: number | string | Date, format?: TimeFormat) {
  return new Date(time).toLocaleDateString("en-US") + ", " + clock(time, format);
}
