import type { ScheduledTask, TaskList, TaskRun, TaskSettings } from "../../../../packages/tasks";
import { onClock, type TimeOfDay } from "../../../../packages/tasks/schedule";
import { daysIn, relativeLabel, runLabel, whenLabel, type Day } from "../../../workbench/tasks/model";

export const isGoing = ({ outcome }: TaskRun) => outcome === "running" || outcome === "waiting";
/** A task as it is saved. What a newer computer added to it stays in. */
export const settingsIn = ({ id: _, next: __, runs: ___, ...task }: ScheduledTask): TaskSettings => task;

/** When a task runs next, in the workbench's words. */
export function nextLabel(task: ScheduledTask, { paused, zone }: TaskList, now: number) {
  const { kind } = task.schedule;
  if (kind === "manual") return "Runs when you start it";
  if (!task.enabled) return "Off";
  if (task.next === null && onClock(task.schedule)) return "No run left";
  if (paused) return "Paused";
  if (task.problem) return "Could not look: " + task.problem;
  if (task.next === null)
    return kind === "webhook" ? "Runs when its URL gets a request" : "Looks every minute";
  return `Next run ${whenLabel(task.next, zone)} (${relativeLabel(task.next, now)})`;
}
export const lastLabel = ({ runs: [last] }: ScheduledTask, now: number) =>
  last ? `Last run ${relativeLabel(last.started, now)}: ${runLabel(last)}` : "";

const two = (value: number) => String(value).padStart(2, "0");
export const timeText = ({ hour, minute }: TimeOfDay) => two(hour) + ":" + two(minute);
export const dayText = ({ year, month, day }: Day) => [year, two(month), two(day)].join("-");
/** A time as it is typed, with 24 hours. */
export function readTime(text: string): TimeOfDay | undefined {
  const [, hour, minute] = /^\s*(\d{1,2})[:.](\d{2})\s*$/.exec(text) ?? [];
  if (hour !== undefined && +hour < 24 && +minute < 60) return { hour: +hour, minute: +minute };
}
export function readDay(text: string): Day | undefined {
  const [, year, month, day] = /^\s*(\d{4})-(\d{1,2})-(\d{1,2})\s*$/.exec(text) ?? [];
  const date = { year: +year, month: +month, day: +day };
  if (date.month >= 1 && date.month <= 12 && date.day >= 1 && date.day <= daysIn(date)) return date;
}
