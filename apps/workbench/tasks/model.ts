// Labels follow T3 Code's scheduledTasksSettings.logic.
import type { AccountRef } from "../../../packages/agents/accounts";
import { heldAccess } from "../../../packages/agents/providers";
import { defaultModel, type Preferences } from "../../../packages/preferences";
import type { Methods, Thread } from "../../../packages/protocol";
import {
  tasksUnavailable,
  type StepRun,
  type TaskRun,
  type TaskSettings,
  type TaskStep,
} from "../../../packages/tasks";
import {
  maxIntervalMinutes,
  maxPerHour,
  onClock,
  wallClock,
  wallTime,
  type Schedule,
  type TimeOfDay,
} from "../../../packages/tasks/schedule";
import { parseFilter } from "../../../packages/tasks/template";
import { counted, formatLocale, t, textLocale } from "../i18n";
import { clock, type TimeFormat } from "../app/time";

const dayNames = (count: number, step: number, part: Intl.DateTimeFormatOptions) => {
  const format = new Intl.DateTimeFormat(textLocale(), { ...part, timeZone: "UTC" });
  // The second of January 2000 was a Sunday.
  return Array.from({ length: count }, (_, i) => format.format(Date.UTC(2000, 0, 2 + i * step)));
};
/** Short names, Sunday first, and January first. */
export const weekdays = () => dayNames(7, 1, { weekday: "short" });
export const months = () => dayNames(12, 30, { month: "short" });
export type Day = { year: number; month: number; day: number };
export const daysIn = ({ year, month }: Omit<Day, "day">) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** What the dialog edits. Every kind of schedule keeps its fields, so switching kinds loses nothing. */
export type Draft = Omit<TaskSettings, "schedule"> & {
  kind: Schedule["kind"];
  every: string;
  unit: "minutes" | "hours";
  time: TimeOfDay;
  days: number[];
  date: Day;
  perHour: string;
  /** The condition of a webhook: a path in the request and its values, with commas between them. */
  only: string;
  values: string;
};
export type Start = Pick<TaskSettings, "project" | "provider" | "account" | "model" | "access">;

/** What a new task in a project starts with: the project's permission mode and model. */
export function taskDefaults(project: string, preferences: Preferences, last: AccountRef): Start {
  const chosen = preferences.defaultProvider;
  const { provider, account }: AccountRef = chosen === "last" ? last : { provider: chosen };
  return {
    project,
    provider,
    account,
    model: defaultModel(preferences, provider),
    access: heldAccess(provider, preferences.defaultAccess),
  };
}
export function newDraft(start: Start, now: number, zone: string): Draft {
  const { year, month, day } = wallClock(now + 86400000, zone);
  const { project, provider, account, model, access } = start;
  return {
    name: "",
    prompt: "",
    ...{ project, provider, account, model, access },
    enabled: true,
    kind: "daily",
    every: "1",
    unit: "hours",
    time: { hour: 9, minute: 0 },
    days: [1, 2, 3, 4, 5],
    date: { year, month, day },
    perHour: "10",
    only: "",
    values: "",
  };
}
/** The step to add after `last`: the same agent, with what that one answered. */
export const nextStep = ({ provider, account, model, access }: Omit<TaskStep, "prompt">): TaskStep => ({
  ...{ provider, account, model, access },
  prompt: "Continue from this result:\n{{previous}}",
});
export function draftOf(task: TaskSettings, now: number, zone: string): Draft {
  const { schedule, ...rest } = task;
  const draft: Draft = { ...newDraft(task, now, zone), ...rest, kind: schedule.kind };
  if (schedule.kind === "interval") {
    const hours = schedule.minutes % 60 === 0;
    const every = String(hours ? schedule.minutes / 60 : schedule.minutes);
    return { ...draft, every, unit: hours ? "hours" : "minutes" };
  }
  if (schedule.kind === "once") {
    const { year, month, day, hour, minute } = wallClock(schedule.at, zone);
    return { ...draft, date: { year, month, day }, time: { hour, minute } };
  }
  if (schedule.kind === "webhook") {
    const { path = "", values = [] } = schedule.only ?? {};
    return { ...draft, perHour: String(schedule.perHour), only: path, values: values.join(", ") };
  }
  if (schedule.kind === "manual") return draft;
  return {
    ...draft,
    time: schedule.time,
    ...(schedule.kind === "weekly" ? { days: schedule.days } : {}),
  };
}
/** The schedule a draft asks for, or why it has none yet. */
export function scheduleOf(draft: Draft, zone: string): Schedule | string {
  switch (draft.kind) {
    case "once":
      return { kind: "once", at: wallTime({ ...draft.date, ...draft.time }, zone) };
    case "interval": {
      const minutes = +draft.every * (draft.unit === "hours" ? 60 : 1);
      return /^\d{1,6}$/.test(draft.every.trim()) && minutes >= 1 && minutes <= maxIntervalMinutes
        ? { kind: "interval", minutes }
        : draft.unit === "hours"
          ? t("Enter a whole number of hours, 1 or more.")
          : t("Enter a whole number of minutes, 1 or more.");
    }
    case "daily":
      return { kind: "daily", time: draft.time };
    case "weekly":
      return draft.days.length
        ? { kind: "weekly", time: draft.time, days: draft.days }
        : t("Choose at least one day.");
    case "manual":
      return { kind: "manual" };
    case "webhook": {
      const perHour = /^\d+$/.test(draft.perHour.trim()) ? +draft.perHour : 0;
      if (perHour < 1 || perHour > maxPerHour)
        return t("Enter how many runs an hour are allowed, 1 to {max}.", { max: maxPerHour });
      const path = draft.only.trim();
      const values = draft.values.split(",").flatMap((item) => item.trim() || []);
      if (!path && !values.length) return { kind: "webhook", perHour };
      const only = parseFilter({ path, values });
      return only
        ? { kind: "webhook", perHour, only }
        : t("Enter a condition as a path such as body.action and up to 20 values.");
    }
  }
}
/** The task a draft asks for, or why it cannot be saved yet. */
export function settingsOf(draft: Draft, zone: string): TaskSettings | string {
  const { name, prompt, project, provider, account, model, access, enabled, thread, steps } = draft;
  const { fresh, start, gate } = draft;
  if (!name.trim()) return t("Enter a name.");
  if (!prompt.trim()) return t("Enter a prompt.");
  if (!project) return t("Choose a project.");
  const schedule = scheduleOf(draft, zone);
  if (typeof schedule === "string") return schedule;
  const empty = steps?.findIndex((step) => !step.prompt.trim()) ?? -1;
  if (empty >= 0) return t("Enter a prompt for step {n}.", { n: empty + 2 });
  return {
    ...{ name, prompt, project, provider, account, model: model.trim(), access, enabled, schedule },
    ...(thread === undefined ? {} : { thread, ...(fresh && { fresh }) }),
    ...(start && { start }),
    ...(gate?.trim() && onClock(schedule) && { gate }),
    ...(steps && { steps: steps.map((step) => ({ ...step, model: step.model.trim() })) }),
  };
}
/** The threads of a project that a task can continue, the latest first. Side chats are not among them. */
export const continuable = (threads: Thread[], project: string) =>
  threads
    .filter(
      (thread) =>
        thread.project === project && !thread.archivedAt && !thread.side && thread.messages.length,
    )
    .sort((a, b) => b.updated - a.updated);

export const timeLabel = ({ hour, minute }: TimeOfDay, format?: TimeFormat) =>
  clock(Date.UTC(2000, 0, 1, hour, minute), format, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
/** A moment as the clocks in `zone` show it. */
export function whenLabel(time: number, zone: string, format?: TimeFormat) {
  const day = new Date(time).toLocaleDateString(formatLocale(), {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return day + ", " + clock(time, format, { hour: "numeric", minute: "2-digit", timeZone: zone });
}
export function scheduleLabel(schedule: Schedule, zone: string, format?: TimeFormat) {
  if (schedule.kind === "once") return t("Once, {when}", { when: whenLabel(schedule.at, zone, format) });
  if (schedule.kind === "interval")
    return schedule.minutes % 60
      ? counted(schedule.minutes, "Every minute", "Every {count} minutes")
      : counted(schedule.minutes / 60, "Every hour", "Every {count} hours");
  if (schedule.kind === "webhook") return t("On webhook");
  if (schedule.kind === "manual") return t("By hand");
  const time = timeLabel(schedule.time, format);
  if (schedule.kind === "daily" || schedule.days.length === 7) return t("Daily at {time}", { time });
  if (schedule.days.join() === "1,2,3,4,5") return t("Weekdays at {time}", { time });
  const names = weekdays();
  return t("{days} at {time}", { days: schedule.days.map((day) => names[day]).join(", "), time });
}
/** How far a time is from now, in the largest unit that fits. */
export function relativeLabel(time: number, now: number) {
  const minutes = Math.ceil(Math.abs(time - now) / 60000);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);
  if (time > now) {
    if (minutes < 2) return t("in under a minute");
    if (minutes < 60) return t("in {n} min", { n: minutes });
    return hours < 24 ? t("in {n} h", { n: hours }) : t("in {n} d", { n: days });
  }
  if (minutes < 2) return t("just now");
  if (minutes < 60) return t("{n} min ago", { n: minutes });
  return hours < 24 ? t("{n} h ago", { n: hours }) : t("{n} d ago", { n: days });
}
export const outcomes: Record<TaskRun["outcome"], string> = {
  waiting: "Waiting",
  running: "Running",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
  skipped: "Skipped",
};
export function runLabel(run: TaskRun | StepRun) {
  if (run.outcome === "running" && "steps" in run && run.steps)
    return t("Running step {n}", { n: run.steps.length });
  return t(outcomes[run.outcome]) + (run.reason ? ": " + t(run.reason) : "");
}

export type TaskEvents = ReturnType<Methods["taskEvents"]>;
/**
 * Hands `on` what the host's scheduler reports for as long as `live` holds. A call that fails
 * is made again after `pause`, from the version the last answer had, so no run is missed.
 */
export async function followTasks(
  ask: (seen: number) => Promise<TaskEvents>,
  on: (events: TaskEvents) => void,
  pause: () => Promise<void>,
  live: () => boolean,
) {
  for (let seen = 0; live();) {
    try {
      const events = await ask(seen);
      if (!live()) return;
      seen = events.version;
      on(events);
    } catch (error) {
      if (error instanceof Error && error.message === tasksUnavailable) return;
      await pause();
    }
  }
}
