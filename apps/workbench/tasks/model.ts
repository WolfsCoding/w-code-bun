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
  wallClock,
  wallTime,
  type Schedule,
  type TimeOfDay,
} from "../../../packages/tasks/schedule";
import { parseFilter } from "../../../packages/tasks/template";
import { clock, type TimeFormat } from "../time";

export const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"];
export const months = "Jan Feb Mar Apr May Jun Jul Aug Sep Oct Nov Dec".split(" ");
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
        : "Enter a whole number of " + draft.unit + ", 1 or more.";
    }
    case "daily":
      return { kind: "daily", time: draft.time };
    case "weekly":
      return draft.days.length
        ? { kind: "weekly", time: draft.time, days: draft.days }
        : "Choose at least one day.";
    case "manual":
      return { kind: "manual" };
    case "webhook": {
      const perHour = /^\d+$/.test(draft.perHour.trim()) ? +draft.perHour : 0;
      if (perHour < 1 || perHour > maxPerHour)
        return `Enter how many runs an hour are allowed, 1 to ${maxPerHour}.`;
      const path = draft.only.trim();
      const values = draft.values.split(",").flatMap((item) => item.trim() || []);
      if (!path && !values.length) return { kind: "webhook", perHour };
      const only = parseFilter({ path, values });
      return only
        ? { kind: "webhook", perHour, only }
        : "Enter a condition as a path such as body.action and up to 20 values.";
    }
  }
}
/** The task a draft asks for, or why it cannot be saved yet. */
export function settingsOf(draft: Draft, zone: string): TaskSettings | string {
  const { name, prompt, project, provider, account, model, access, enabled, thread, steps } = draft;
  if (!name.trim()) return "Enter a name.";
  if (!prompt.trim()) return "Enter a prompt.";
  if (!project) return "Choose a project.";
  const schedule = scheduleOf(draft, zone);
  if (typeof schedule === "string") return schedule;
  const empty = steps?.findIndex((step) => !step.prompt.trim()) ?? -1;
  if (empty >= 0) return `Enter a prompt for step ${empty + 2}.`;
  return {
    ...{ name, prompt, project, provider, account, model: model.trim(), access, enabled, schedule },
    ...(thread === undefined ? {} : { thread }),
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
  const day = new Date(time).toLocaleDateString([], {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return day + ", " + clock(time, format, { hour: "numeric", minute: "2-digit", timeZone: zone });
}
const count = (amount: number, unit: string) =>
  amount === 1 ? "Every " + unit : `Every ${amount} ${unit}s`;
export function scheduleLabel(schedule: Schedule, zone: string, format?: TimeFormat) {
  if (schedule.kind === "once") return "Once, " + whenLabel(schedule.at, zone, format);
  if (schedule.kind === "interval")
    return schedule.minutes % 60
      ? count(schedule.minutes, "minute")
      : count(schedule.minutes / 60, "hour");
  if (schedule.kind === "webhook") return "On webhook";
  if (schedule.kind === "manual") return "By hand";
  const time = timeLabel(schedule.time, format);
  if (schedule.kind === "daily" || schedule.days.length === 7) return "Daily at " + time;
  if (schedule.days.join() === "1,2,3,4,5") return "Weekdays at " + time;
  return schedule.days.map((day) => weekdays[day]).join(", ") + " at " + time;
}
/** How far a time is from now, in the largest unit that fits. */
export function relativeLabel(time: number, now: number) {
  const minutes = Math.ceil(Math.abs(time - now) / 60000);
  const hours = Math.round(minutes / 60);
  const amount =
    minutes < 60 ? minutes + " min" : hours < 24 ? hours + " h" : Math.round(hours / 24) + " d";
  if (time > now) return minutes < 2 ? "in under a minute" : "in " + amount;
  return minutes < 2 ? "just now" : amount + " ago";
}
const outcomes: Record<TaskRun["outcome"], string> = {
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
    return "Running step " + run.steps.length;
  return outcomes[run.outcome] + (run.reason ? ": " + run.reason : "");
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
