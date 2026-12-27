// Labels follow T3 Code's scheduledTasksSettings.logic.
import * as Effect from "effect/Effect";
import { followVersions } from "../app/subscriptions";
import type { AccountRef } from "@w-code/agents/accounts";
import { heldAccess } from "@w-code/agents/providers";
import { defaultModel, type Preferences } from "@w-code/preferences";
import type { Methods, TaskThread } from "@w-code/contracts";
import {
  tasksUnavailable,
  type AskStep,
  type FlowStep,
  type ScheduledTask,
  type StepRun,
  type TaskRun,
  type TaskSettings,
  type TaskStep,
  type WebhookOutcome,
} from "@w-code/tasks";
import {
  maxDeliveryAge,
  maxIntervalMinutes,
  maxPerHour,
  onClock,
  onOpened,
  wallClock,
  wallTime,
  type Schedule,
  type TimeOfDay,
  type WebhookSignature,
} from "@w-code/tasks/schedule";
import { isKey, parseFilter, type WebhookFilter } from "@w-code/tasks/template";
import { clock, type TimeFormat } from "../app/time";

export const weekdays = ["Sun", "Mon", "Tue", "Wed", "Thu", "Fri", "Sat"] as const;
export const months = ["Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec"] as const;
export type Day = { year: number; month: number; day: number };
export const daysIn = ({ year, month }: Omit<Day, "day">) =>
  new Date(Date.UTC(year, month, 0)).getUTCDate();

/** A filter as it is edited. Several values have commas between them. */
export type FilterDraft = { path: string; op: WebhookFilter["op"]; value: string };
/** What the dialog edits. Every kind of schedule keeps its fields, so switching kinds loses nothing. */
export type Draft = Omit<TaskSettings, "schedule"> & {
  kind: Schedule["kind"];
  every: string;
  unit: "minutes" | "hours";
  time: TimeOfDay;
  days: number[];
  date: Day;
  perHour: string;
  filters: FilterDraft[];
  signature?: WebhookSignature;
  /** A new signing secret. A saved one is never shown. */
  secret: string;
  duplicateKey: string;
  coalesceKey: string;
  coalesceWindowSeconds: string;
  maxDeliveryAgeMinutes: string;
  savedAt?: number;
  runAt?: string;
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
    filters: [],
    secret: "",
    duplicateKey: "",
    coalesceKey: "",
    coalesceWindowSeconds: "",
    maxDeliveryAgeMinutes: "",
  };
}
export const agentOf = ({ provider, account, model, access }: Omit<TaskStep, "prompt">) => ({
  ...{ provider, account, model, access },
});
/** The answers as one text with commas. What is typed stays as it is until it is saved. */
export const choicesText = (choices: string[]) => choices.join(",");
export const choicesOf = (text: string) => text.split(",");
export const newQuestion = (): AskStep => ({
  ask: "Go on with this?\n{{previous}}",
  choices: choicesOf("Yes, No"),
});
/** The step to add after `last`: the same agent, with what that one answered. */
export const nextStep = (last: Omit<TaskStep, "prompt">): TaskStep => ({
  ...agentOf(last),
  ...(last.retries && { retries: last.retries }),
  prompt: "Continue from this result:\n{{previous}}",
});
export function draftOf(task: TaskSettings, now: number, zone: string): Draft {
  const { schedule, ...rest } = task;
  const steps = task.steps?.map((step) =>
    "ask" in step ? { ...step, choices: choicesOf(step.choices.join(", ")) } : step,
  );
  const draft: Draft = { ...newDraft(task, now, zone), ...rest, steps, kind: schedule.kind };
  if (schedule.kind === "interval") {
    const hours = schedule.minutes % 60 === 0;
    const every = String(hours ? schedule.minutes / 60 : schedule.minutes);
    return { ...draft, every, unit: hours ? "hours" : "minutes" };
  }
  if (schedule.kind === "once") {
    const { year, month, day, hour, minute } = wallClock(schedule.at, zone);
    return { ...draft, date: { year, month, day }, time: { hour, minute }, savedAt: schedule.at };
  }
  if (schedule.kind === "webhook" || onOpened(schedule)) {
    const { perHour, filters = [] } = schedule;
    const { signature, duplicateKey = "" } = schedule.kind === "webhook" ? schedule : {};
    return {
      ...{ ...draft, perHour: String(perHour), signature, duplicateKey },
      ...(schedule.kind === "webhook" && {
        coalesceKey: schedule.coalesceKey ?? "",
        coalesceWindowSeconds: String(schedule.coalesceWindowSeconds ?? ""),
        maxDeliveryAgeMinutes: String(schedule.maxDeliveryAgeMinutes ?? ""),
      }),
      filters: filters.map((filter) => ({
        ...{ path: filter.path, op: filter.op },
        value:
          filter.op === "in" ? filter.values.join(", ") : filter.op === "exists" ? "" : filter.value,
      })),
    };
  }
  if (schedule.kind === "manual") return draft;
  return {
    ...draft,
    time: schedule.time,
    ...(schedule.kind === "weekly" ? { days: schedule.days } : {}),
  };
}
/** Use local time for one-off instants. A repeated hour keeps its saved offset. */
export function dateTimeLocal(time: number) {
  const date = new Date(time);
  return new Date(time - date.getTimezoneOffset() * 60000).toISOString().slice(0, 16);
}
export function localInstant(value: string, saved?: number) {
  const at = new Date(value).getTime();
  if (!Number.isFinite(at)) return "Pick a date and time.";
  if (dateTimeLocal(at) !== value) return "That time does not exist in your time zone.";
  if (saved !== undefined) {
    if (dateTimeLocal(saved) === value) return saved;
    const shifted = Date.parse(value + "Z") + new Date(saved).getTimezoneOffset() * 60000;
    if (dateTimeLocal(shifted) === value) return shifted;
  }
  return at;
}
/** The schedule a draft asks for, or why it has none yet. */
export function scheduleOf(draft: Draft, zone: string): Schedule | string {
  if ((draft.kind === "weekly" || draft.kind === "daily") && !Number.isFinite(draft.time.hour))
    return "Pick a time.";
  switch (draft.kind) {
    case "once": {
      const at =
        draft.runAt === undefined
          ? wallTime({ ...draft.date, ...draft.time }, zone)
          : localInstant(draft.runAt, draft.savedAt);
      return typeof at === "string" ? at : { kind: "once", at };
    }
    case "interval": {
      const minutes = +draft.every * (draft.unit === "hours" ? 60 : 1);
      return (draft.unit === "minutes" || /^\d{1,6}$/.test(draft.every.trim())) &&
        minutes >= 1 &&
        minutes <= maxIntervalMinutes
        ? { kind: "interval", minutes: Math.round(minutes * 60000) / 60000 }
        : draft.unit === "hours"
          ? "Enter a whole number of hours, 1 or more."
          : "Enter an interval of at least one minute.";
    }
    case "daily":
      return { kind: "daily", time: draft.time };
    case "weekly":
      return draft.days.length
        ? { kind: "weekly", time: draft.time, days: draft.days }
        : "Choose at least one day.";
    case "manual":
      return { kind: "manual" };
    case "issues":
    case "pulls":
    case "webhook": {
      const perHour = /^\d+$/.test(draft.perHour.trim()) ? +draft.perHour : 0;
      if (perHour < 1 || perHour > maxPerHour)
        return `Enter how many runs an hour are allowed, 1 to ${maxPerHour}.`;
      const filters: WebhookFilter[] = [];
      for (const [i, { path, op, value }] of draft.filters.entries()) {
        const values = value.split(",").flatMap((item) => item.trim() || []);
        const filter = parseFilter({ path: path.trim(), op, value: value.trim(), values });
        if (!filter) return `Enter a path such as body.action and a value for filter ${i + 1}.`;
        filters.push(filter);
      }
      const limits = { perHour, ...(filters.length && { filters }) };
      if (draft.kind !== "webhook") return { kind: draft.kind, ...limits };
      const duplicateKey = draft.duplicateKey.trim();
      if (duplicateKey && !isKey(duplicateKey))
        return "Enter a duplicate key that names a part of the request, such as {{body.id}}.";
      const coalesceKey = draft.coalesceKey.trim();
      const seconds = draft.coalesceWindowSeconds.trim();
      const age = draft.maxDeliveryAgeMinutes.trim();
      if (coalesceKey && !isKey(coalesceKey))
        return "Coalesce key must contain a valid request placeholder.";
      if (seconds && (!Number.isInteger(+seconds) || +seconds < 10 || +seconds > 3600))
        return "Coalesce window must be whole seconds from 10 to 3600.";
      if (age && (!Number.isInteger(+age) || +age < 1 || +age > maxDeliveryAge))
        return `Enter whole minutes from 1 to ${maxDeliveryAge}, or leave it blank.`;
      const { signature } = draft;
      if (signature && !/^[\w-]+$/.test(signature.header.trim()))
        return "Enter the header that has the signature.";
      return {
        ...{ kind: "webhook", ...limits },
        ...(signature && { signature: { ...signature, header: signature.header.trim() } }),
        ...(duplicateKey && { duplicateKey }),
        ...(coalesceKey && { coalesceKey }),
        ...(seconds && { coalesceWindowSeconds: +seconds }),
        ...(age && { maxDeliveryAgeMinutes: +age }),
      };
    }
  }
}
/** The task a draft asks for, or why it cannot be saved yet. */
export function settingsOf(draft: Draft, zone: string): TaskSettings | string {
  const { name, prompt, project, provider, account, model, access, enabled, thread, steps } = draft;
  const { fresh, start, gate, retries } = draft;
  if (!name.trim()) return "Enter a name.";
  if (!prompt.trim()) return "Enter a prompt.";
  if (!project) return "Choose a project.";
  if (start?.kind === "existing" && !start.path.trim())
    return "Enter the path of the checkout to run in.";
  const schedule = scheduleOf(draft, zone);
  if (typeof schedule === "string") return schedule;
  for (const [i, step] of steps?.entries() ?? [])
    if ("ask" in step ? !step.ask.trim() : !step.prompt.trim())
      return "ask" in step ? `Enter a question for step ${i + 2}.` : `Enter a prompt for step ${i + 2}.`;
  return {
    ...{ name, prompt, project, provider, account, model: model.trim(), access, enabled, schedule },
    ...(thread === undefined ? {} : { thread, ...(fresh && { fresh }) }),
    ...(draft.createdFrom && { createdFrom: draft.createdFrom }),
    ...(thread !== undefined && !fresh && draft.sendMode === "auto" && { sendMode: "auto" }),
    ...(draft.effort && { effort: draft.effort }),
    ...(draft.speed && { speed: draft.speed }),
    ...(draft.ultracode && access === "full-access" && { ultracode: true }),
    ...(start && { start }),
    ...(gate?.trim() && onClock(schedule) && { gate }),
    ...(steps && {
      ...(retries && { retries }),
      steps: steps.map((step) =>
        "ask" in step
          ? { ...step, choices: step.choices.flatMap((choice) => choice.trim() || []) }
          : { ...step, model: step.model.trim() },
      ),
    }),
  };
}
/** The threads of a project that a task can continue, the latest first. Side chats are not among them. */
export const continuable = (threads: TaskThread[], project: string) =>
  threads
    .filter((thread) => thread.project === project && !thread.archivedAt && !thread.side)
    .sort((a, b) => b.updated - a.updated);

export const timeLabel = ({ hour, minute }: TimeOfDay, format?: TimeFormat) =>
  clock(Date.UTC(2000, 0, 1, hour, minute), format, {
    hour: "numeric",
    minute: "2-digit",
    timeZone: "UTC",
  });
/** A moment as the clocks in `zone` show it. */
export function whenLabel(time: number, zone: string, format?: TimeFormat) {
  const day = new Date(time).toLocaleDateString("en-US", {
    timeZone: zone,
    weekday: "short",
    month: "short",
    day: "numeric",
  });
  return day + ", " + clock(time, format, { hour: "numeric", minute: "2-digit", timeZone: zone });
}
export function zoneLabel(timeZone: string, at?: number | null) {
  if (["Etc/UTC", "UTC", "GMT"].includes(timeZone)) return "UTC";
  try {
    return (
      new Intl.DateTimeFormat("en-US", { timeZone, timeZoneName: at == null ? "shortGeneric" : "short" })
        .formatToParts(at ?? Date.now())
        .find((part) => part.type === "timeZoneName")?.value ?? timeZone
    );
  } catch {
    return timeZone;
  }
}
export function scheduleLabel(schedule: Schedule, zone: string, format?: TimeFormat) {
  if (schedule.kind === "once") return `Once, ${whenLabel(schedule.at, zone, format)}`;
  if (schedule.kind === "interval") {
    const { minutes } = schedule;
    if (minutes % 60) return minutes === 1 ? "Every minute" : `Every ${minutes} minutes`;
    return minutes === 60 ? "Every hour" : `Every ${minutes / 60} hours`;
  }
  if (schedule.kind === "webhook") return "On webhook";
  if (schedule.kind === "manual") return "By hand";
  if (onOpened(schedule)) return schedule.kind === "issues" ? "On new issues" : "On new pull requests";
  const time = timeLabel(schedule.time, format);
  if (schedule.kind === "daily" || schedule.days.length === 7) return `Daily at ${time}`;
  if (schedule.days.join() === "1,2,3,4,5") return `Weekdays at ${time}`;
  return `${schedule.days.map((day) => weekdays[day]).join(", ")} at ${time}`;
}
/** How far a time is from now, in the largest unit that fits. */
export function relativeLabel(time: number, now: number) {
  const minutes = Math.ceil(Math.abs(time - now) / 60000);
  const hours = Math.round(minutes / 60);
  const days = Math.round(hours / 24);
  if (time > now) {
    if (minutes < 2) return "in under a minute";
    if (minutes < 60) return `in ${minutes} min`;
    return hours < 24 ? `in ${hours} h` : `in ${days} d`;
  }
  if (minutes < 2) return "just now";
  if (minutes < 60) return `${minutes} min ago`;
  return hours < 24 ? `${hours} h ago` : `${days} d ago`;
}
export const outcomes: Record<TaskRun["outcome"] | StepRun["outcome"], string> = {
  waiting: "Waiting",
  running: "Running",
  paused: "Paused",
  retrying: "Failed",
  asking: "Waiting for your answer",
  completed: "Completed",
  failed: "Failed",
  stopped: "Stopped",
  interrupted: "Interrupted",
  skipped: "Skipped",
};
export function runLabel(run: TaskRun | StepRun) {
  if (run.outcome === "running" && "steps" in run && run.steps.length) {
    const at = (outcome: StepRun["outcome"]) =>
      run.steps.flatMap((step) => (step.outcome === outcome ? [step.step] : [])).join(", ");
    const working = at("running");
    if (!working && at("retrying")) return `Waiting to try step ${at("retrying")} again`;
    // Between two steps, the last one is shown.
    const n = working || run.steps.at(-1)!.step;
    return run.pausing ? `Running step ${n}, then pausing` : `Running step ${n}`;
  }
  return outcomes[run.outcome] + (run.reason ? ": " + run.reason : "");
}

/** What only the user can move on: runs that paused by themselves, and questions of any run. */
export function needsYou(tasks: ScheduledTask[]) {
  return tasks.flatMap((task) =>
    task.runs.flatMap((run) => {
      if (!("steps" in run) || (run.outcome !== "paused" && run.outcome !== "running")) return [];
      const asking = run.steps.filter((step) => step.question);
      const stuck = run.outcome === "paused" && !!run.reason && !asking.length;
      return asking.length || stuck ? [{ task, run, asking }] : [];
    }),
  );
}
export type Needed = ReturnType<typeof needsYou>[number];

export const deliveryLabels: Record<WebhookOutcome, string> = {
  accepted: "Ran",
  pending: "Opened window",
  coalesced: "Coalesced",
  expired: "Too old",
  filtered: "Filtered",
  duplicate: "Duplicate",
  unsigned: "Bad signature",
  off: "Task off",
  refused: "Refused",
};

export type TaskEvents = ReturnType<Methods["taskEvents"]>;
/**
 * Hands `on` what the host's scheduler reports for as long as `live` holds. A call that fails
 * is made again after `pause`, from the version the last answer had, so no run is missed.
 */
export function followTasks(
  ask: (seen: number) => Promise<TaskEvents>,
  on: (events: TaskEvents) => void,
  pause: () => Promise<void>,
  live: () => boolean,
) {
  return Effect.runPromise(
    followVersions(
      (seen) => Effect.tryPromise({ try: () => ask(seen), catch: (error) => error }),
      on,
      (error) => error instanceof Error && error.message === tasksUnavailable,
      Effect.promise(pause),
      live,
    ),
  );
}
