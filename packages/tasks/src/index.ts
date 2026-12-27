// Browser-safe: the workbench imports this file directly.
import { isAccess, type Access } from "@w-code/agents/access";
import { isProvider, type Provider } from "@w-code/agents/providers";
import { modelPattern } from "@w-code/preferences";
import { onClock, parseSchedule, type Schedule } from "./schedule";

/** One prompt and the agent that gets it. */
export type TaskStep = {
  prompt: string;
  provider: Provider;
  /** The account of the provider, where it is not the first one. */
  account?: string;
  /** Empty leaves the model to the CLI. */
  model: string;
  access: Access;
  effort?: string;
  speed?: string;
  ultracode?: boolean;
  /** How often a step of a workflow is tried again when it fails. */
  retries?: number;
};
/** Whether a step starts with the one before it, rather than once that one completed. */
type Together = { together?: true };
/** A step that puts a question to the user. Its result is the answer. */
export type AskStep = Together & { ask: string; choices: string[] };
/** A step of a workflow after the first. */
export type FlowStep = (TaskStep & Together) | AskStep;
/** What the user enters for a scheduled task. */
export type TaskSettings = TaskStep & {
  name: string;
  /** The project a run starts its thread in. */
  project: string;
  /**
   * What a workflow does after its first step, which is the prompt above. Each step with an agent
   * has a thread of its own.
   */
  steps?: FlowStep[];
  schedule: Schedule;
  enabled: boolean;
  /**
   * The thread every run continues, or null until the first run has started it. Absent when each
   * run starts a thread of its own. Such a run has the provider, model and permission mode of the
   * thread. `access` is then the most it may run with: Full access only when the user saw that here.
   */
  thread?: string | null;
  /** Each run in that one thread starts a session that knows nothing of the runs before it. */
  fresh?: true;
  /** Try steering a busy conversation before queueing a new turn. */
  sendMode?: "auto" | "queue";
  /** The thread whose agent originally scheduled this task. */
  createdFrom?: string;
  /**
   * A new worktree of the project for each run, or for the thread that the first run starts. Without
   * a `base` it starts from the branch the project folder has checked out.
   */
  start?: { kind: "worktree"; base?: string; fromRemote?: boolean } | { kind: "existing"; path: string };
  /** A command that decides whether a run on the schedule starts. Only exit code 0 lets it. */
  gate?: string;
};
type Started = "running" | "completed" | "failed" | "stopped" | "interrupted";
/** A step that a run of a workflow has started, in the thread of its latest attempt. */
export type StepRun = {
  /** Counted from 1. */
  step: number;
  started: number;
  outcome: Started | "retrying" | "asking";
  reason?: string;
  /** Absent for a question. */
  thread?: string;
  attempt: number;
  /** When a step that failed is tried again. */
  again?: number;
  /** What the user is asked, while the step waits for the answer. */
  question?: { text: string; choices: string[] };
};
export type TaskRun = {
  id: number;
  /** The time the schedule asked for. Absent when something else or the user started the run. */
  slot?: number;
  webhook?: true;
  /** The new issue or pull request that started it, such as `#12 Search is slow`. */
  about?: string;
  started: number;
} & (
  | { outcome: "skipped" | "waiting"; reason: string }
  /** `thread` is the one the run created or continued. */
  | { outcome: Started; thread: string; reason?: string }
  /** A run of a workflow. `pausing` says that it pauses once the step that works is done. */
  | { outcome: Started | "paused"; steps: StepRun[]; reason?: string; pausing?: true }
);
export type ScheduledTask = TaskSettings & {
  id: string;
  /** The next run, or null when the task is off or has no run left. */
  next: number | null;
  /** Why it cannot look for new issues or pull requests now. */
  problem?: string;
  /** The latest runs, newest first. */
  runs: TaskRun[];
};
export type TaskList = {
  paused: boolean;
  /** The time zone daily and weekly runs are counted in. */
  zone: string;
  tasks: ScheduledTask[];
};

/** What became of a request to a webhook. `accepted` ones wait for their run or have started it. */
export type WebhookOutcome =
  | "accepted"
  | "filtered"
  | "duplicate"
  | "unsigned"
  | "off"
  | "refused"
  | "coalesced"
  | "expired"
  | "pending";
export type WebhookDelivery = {
  id: number;
  received: number;
  outcome: WebhookOutcome;
  /** What its sender was answered. */
  message: string;
  /** The size of its body. */
  bytes: number;
  /** The thread of the run it started. */
  thread?: string;
};
/** A request as it is kept: without the values of credentials, and with the start of a long body. */
export type WebhookDetails = WebhookDelivery & {
  signatureVerified?: boolean;
  promptPreview?: string;
  promptSent?: boolean;
  emptyFields?: string[];
  headers: [name: string, value: string][];
  query: string;
  body: string;
};
/** The address requests to a task go to, and why it will not last when it will not. */
export type TaskWebhook = { url: string; note?: string };

/** What the host answers a turn it is asked to start in a thread that already runs one. */
export const threadBusy = "This thread is already working";
/** What a host without scheduled tasks answers every call about them with. */
export const tasksUnavailable = "Scheduled tasks need the built-in workbench.";
export const maxTaskName = 100;
export const maxTaskPrompt = 20000;
export const maxSteps = 10;
export const maxRetries = 3;
export const maxChoices = 6;
export const maxChoice = 100;
export const maxGate = 4096;

const fields = (value: unknown) =>
  (value && typeof value === "object" ? value : {}) as Record<string, unknown>;
function parseStep(value: unknown): TaskStep {
  const input = fields(value);
  const { provider, account, model, access, retries = 0 } = input;
  const prompt = typeof input.prompt === "string" ? input.prompt.trim() : "";
  if (!prompt) throw Error("Enter a prompt.");
  if (prompt.length > maxTaskPrompt) throw Error("Enter a shorter prompt.");
  if (!isProvider(provider) || (account !== undefined && typeof account !== "string"))
    throw Error("Choose a provider.");
  if (typeof model !== "string" || (model && !modelPattern.test(model)))
    throw Error("Enter a valid model ID without spaces.");
  if (!isAccess(access)) throw Error("Choose a permission mode.");
  if (typeof retries !== "number" || !Number.isInteger(retries) || retries < 0 || retries > maxRetries)
    throw Error(`A step can be tried again up to ${maxRetries} times.`);
  const { effort, speed, ultracode } = input;
  for (const option of [effort, speed])
    if (option !== undefined && (typeof option !== "string" || !modelPattern.test(option)))
      throw Error("Choose a valid model option.");
  return {
    ...{ prompt, provider, model, access },
    ...(typeof effort === "string" && { effort }),
    ...(typeof speed === "string" && { speed }),
    ...(ultracode === true && access === "full-access" && { ultracode }),
    ...(account === undefined ? {} : { account }),
    ...(retries && { retries }),
  };
}
function parseFlowStep(value: unknown): FlowStep {
  const { ask, choices, together } = fields(value);
  const beside: Together = together === true ? { together } : {};
  if (ask === undefined) return { ...parseStep(value), ...beside };
  const text = typeof ask === "string" ? ask.trim() : "";
  if (!text) throw Error("Enter a question.");
  if (text.length > maxTaskPrompt) throw Error("Enter a shorter question.");
  const named = Array.isArray(choices) ? choices.map((item) => String(item).trim()) : [];
  if (named.length > maxChoices || named.some((item) => !item || item.length > maxChoice))
    throw Error(`Enter up to ${maxChoices} short answers.`);
  return { ask: text, choices: [...new Set(named)], ...beside };
}
/** The steps of a workflow in the groups that start together, counted from 1. */
export function stepGroups(steps: FlowStep[]) {
  const groups = [[1]];
  for (const [i, { together }] of steps.entries())
    if (together) groups.at(-1)!.push(i + 2);
    else groups.push([i + 2]);
  return groups;
}
function parseStart(value: unknown): TaskSettings["start"] {
  const { kind, base, path, fromRemote } = fields(value);
  if (kind === "existing") {
    if (typeof path !== "string" || !path.trim() || path.includes("\0"))
      throw Error("Enter the path of the checkout to run in.");
    return { kind, path: path.trim() };
  }
  if (value === undefined || kind === "checkout") return;
  if (kind !== "worktree" || (base !== undefined && (typeof base !== "string" || base.length > 250)))
    throw Error("Choose where the task runs.");
  return {
    kind,
    ...(typeof fromRemote === "boolean" && { fromRemote }),
    ...(base?.trim() && { base: base.trim() }),
  };
}
/** The task in `value`. Throws what to tell the user when it is incomplete. */
export function parseTask(value: unknown): TaskSettings {
  const input = fields(value);
  const name = typeof input.name === "string" ? input.name.trim() : "";
  const { project, enabled, thread, steps } = input;
  const schedule = parseSchedule(input.schedule);
  const start = parseStart(input.start);
  const gate = typeof input.gate === "string" ? input.gate.trim() : "";
  if (!name) throw Error("Enter a name.");
  if (name.length > maxTaskName) throw Error("Enter a shorter name.");
  if (typeof project !== "string" || !project) throw Error("Choose a project.");
  if (!schedule) throw Error("Choose when the task runs.");
  if (thread !== undefined && thread !== null && (typeof thread !== "string" || !thread))
    throw Error("Choose a thread.");
  if (steps !== undefined && (!Array.isArray(steps) || !steps.length || steps.length >= maxSteps))
    throw Error(`A workflow has 2 to ${maxSteps} steps.`);
  if (steps && thread !== undefined) throw Error("Each step of a workflow has a thread of its own.");
  if (gate.length > maxGate || /\p{Cc}/u.test(gate)) throw Error("Enter a gate script of one line.");
  return {
    ...{ name, project, ...parseStep(steps ? input : { ...input, retries: 0 }) },
    ...{ schedule, enabled: enabled !== false },
    ...(thread === undefined ? {} : { thread, ...(input.fresh === true && { fresh: true }) }),
    ...(thread !== undefined && !input.fresh && input.sendMode === "auto" && { sendMode: "auto" }),
    ...(typeof input.createdFrom === "string" &&
      input.createdFrom && { createdFrom: input.createdFrom }),
    ...(start && { start }),
    ...(gate && onClock(schedule) && { gate }),
    ...(steps && { steps: steps.map(parseFlowStep) }),
  };
}
