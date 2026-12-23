// Browser-safe: the workbench imports this file directly.
import { isAccess, type Access } from "../agents/access";
import { modelPattern } from "../preferences";
import { parseSchedule, type Schedule } from "./schedule";

type Provider = "codex" | "claude";
/** What the user enters for a scheduled task. */
export type TaskSettings = {
  name: string;
  prompt: string;
  /** The project a run starts its thread in. */
  project: string;
  provider: Provider;
  /** Empty leaves the model to the CLI. */
  model: string;
  access: Access;
  schedule: Schedule;
  enabled: boolean;
  /**
   * The thread every run continues, or null until the first run has started it. Absent when each
   * run starts a thread of its own. Such a run has the provider, model and permission mode of the
   * thread. `access` is then the most it may run with: Full access only when the user saw that here.
   */
  thread?: string | null;
};
export type TaskRun = {
  id: number;
  /** The time the schedule asked for. Absent when a webhook or the user started the run. */
  slot?: number;
  webhook?: true;
  started: number;
} & (
  | { outcome: "skipped" | "waiting"; reason: string }
  | {
      outcome: "running" | "completed" | "failed" | "stopped" | "interrupted";
      /** The thread the run created or continued. */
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

/** The address requests to a task go to, and why it will not last when it will not. */
export type TaskWebhook = { url: string; note?: string };

/** What the host answers a turn it is asked to start in a thread that already runs one. */
export const threadBusy = "This thread is already working";
/** What a host without scheduled tasks answers every call about them with. */
export const tasksUnavailable = "Scheduled tasks need the built-in workbench.";
export const maxTaskName = 100;
export const maxTaskPrompt = 20000;

/** The task in `value`. Throws what to tell the user when it is incomplete. */
export function parseTask(value: unknown): TaskSettings {
  const input = (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  const { project, provider, model, access, enabled, thread } = input;
  const schedule = parseSchedule(input.schedule);
  if (!name) throw Error("Enter a name.");
  if (name.length > maxTaskName) throw Error("Enter a shorter name.");
  if (!prompt) throw Error("Enter a prompt.");
  if (prompt.length > maxTaskPrompt) throw Error("Enter a shorter prompt.");
  if (typeof project !== "string" || !project) throw Error("Choose a project.");
  if (provider !== "codex" && provider !== "claude") throw Error("Choose a provider.");
  if (typeof model !== "string" || (model && !modelPattern.test(model)))
    throw Error("Enter a valid model ID without spaces.");
  if (!isAccess(access)) throw Error("Choose a permission mode.");
  if (!schedule) throw Error("Choose when the task runs.");
  if (thread !== undefined && thread !== null && (typeof thread !== "string" || !thread))
    throw Error("Choose a thread.");
  return {
    ...{ name, prompt, project, provider, model, access, schedule, enabled: enabled !== false },
    ...(thread === undefined ? {} : { thread }),
  };
}
