import type { Preferences } from "../../packages/preferences";

export type TimeFormat = Preferences["timeFormat"];
/** The clock part of every time the app shows. The locale decides unless the user picked one. */
export function clock(
  time: number | string | Date,
  format: TimeFormat = "locale",
  options: Intl.DateTimeFormatOptions = { hour: "numeric", minute: "2-digit" },
) {
  const hourCycle = { locale: undefined, "12-hour": "h12", "24-hour": "h23" } as const;
  return new Date(time).toLocaleTimeString([], { ...options, hourCycle: hourCycle[format] });
}
export function dateTime(time: number | string | Date, format?: TimeFormat) {
  return new Date(time).toLocaleDateString() + ", " + clock(time, format);
}
