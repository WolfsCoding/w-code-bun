// Browser-safe: the workbench imports this file directly.
import { isAccess, type Access } from "../agents/access";
import { isProvider, type Provider } from "../agents/providers";
import { modelPattern } from "../preferences";
import { parseSchedule, type Schedule } from "./schedule";

/** What the user enters for a scheduled task. */
export type TaskSettings = {
  name: string;
  prompt: string;
  /** The project a run starts its thread in. */
  project: string;
  provider: Provider;
  /** The account of the provider, where it is not the first one. */
  account?: string;
  /** Empty leaves the model to the CLI. */
  model: string;
  access: Access;
  schedule: Schedule;
  enabled: boolean;
};
export type TaskRun = {
  id: number;
  /** The time the schedule asked for. Absent when the user ran the task by hand. */
  slot?: number;
  started: number;
} & (
  | { outcome: "skipped"; reason: string }
  | {
      outcome: "running" | "completed" | "failed" | "stopped" | "interrupted";
      /** The thread the run created. */
      thread: string;
      reason?: string;
    }
);
export type ScheduledTask = TaskSettings & {
  id: string;
  /** The next run, or null when the task is off or has no run left. */
  next: number | null;
  /** The latest runs, newest first. */
  runs: TaskRun[];
};
export type TaskList = {
  paused: boolean;
  /** The time zone daily and weekly runs are counted in. */
  zone: string;
  tasks: ScheduledTask[];
};

/** What a host without scheduled tasks answers every call about them with. */
export const tasksUnavailable = "Scheduled tasks need the built-in workbench.";
export const maxTaskName = 100;
export const maxTaskPrompt = 20000;

/** The task in `value`. Throws what to tell the user when it is incomplete. */
export function parseTask(value: unknown): TaskSettings {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const { project, provider, account, model, access, enabled } = input;
  const schedule = parseSchedule(input.schedule);
  if (!name) throw Error("Enter a name.");
  if (name.length > maxTaskName) throw Error("Enter a shorter name.");
  if (!prompt) throw Error("Enter a prompt.");
  if (prompt.length > maxTaskPrompt) throw Error("Enter a shorter prompt.");
  if (typeof project !== "string" || !project) throw Error("Choose a project.");
  if (!isProvider(provider) || (account !== undefined && typeof account !== "string"))
    throw Error("Choose a provider.");
  if (typeof model !== "string" || (model && !modelPattern.test(model)))
    throw Error("Enter a valid model ID without spaces.");
  if (!isAccess(access)) throw Error("Choose a permission mode.");
  if (!schedule) throw Error("Choose when the task runs.");
  return {
    name,
    prompt,
    project,
    provider,
    ...(account === undefined ? {} : { account }),
    model,
    access,
    schedule,
    enabled: enabled !== false,
  };
}
