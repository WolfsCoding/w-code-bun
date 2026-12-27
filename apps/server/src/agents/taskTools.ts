// Tool behavior and wording follow T3 Code's scheduled task tools. See NOTICE.md.
import { accessModes, isAccess } from "@w-code/agents/access";
import { cliProviders, heldAccess, providerNames, type Found } from "@w-code/agents/providers";
import {
  maxTaskName,
  maxTaskPrompt,
  type ScheduledTask,
  type TaskList,
  type TaskSettings,
} from "@w-code/tasks";
import { maxIntervalMinutes, minIntervalMinutes, type Schedule } from "@w-code/tasks/schedule";
import { agentTool, within, type AgentTool, type Caller } from "./agentServer";
import { notDelegate, reach, type Reach } from "./reach";

type Deps = Reach & {
  providers: () => Promise<Found>;
  tasks: {
    tasks: () => Promise<TaskList>;
    saveTask: (task: TaskSettings, id?: string) => Promise<TaskList>;
    removeTask: (id: string) => Promise<TaskList>;
    runTask: (id: string) => Promise<TaskList>;
  };
};
const weekdays = ["sunday", "monday", "tuesday", "wednesday", "thursday", "friday", "saturday"] as const;
const kinds = ["once", "interval", "daily", "weekly", "manual"] as const;
const iso = (time: number) => new Date(time).toISOString();
const taskField = { type: "string", description: "A task id from list_scheduled_tasks." } as const;

type When = {
  when?: (typeof kinds)[number];
  at?: string;
  minutes?: number;
  time?: string;
  days?: string[];
};
/** The schedule a call describes, or undefined when it leaves it alone. */
function scheduleOf({ when, at, minutes, time, days }: When): Schedule | undefined {
  if (when === undefined) {
    if (at ?? minutes ?? time ?? days) throw Error("Give `when` with the time.");
    return;
  }
  if (when === "manual") return { kind: when };
  if (when === "once") {
    if (!at || !/T.*(?:Z|[+-]\d\d:?\d\d)$/.test(at) || Number.isNaN(Date.parse(at)))
      throw Error("Give `at` as an ISO time with a time zone.");
    return { kind: when, at: Date.parse(at) };
  }
  if (when === "interval") {
    if (minutes === undefined) throw Error("Give the minutes between two runs.");
    return { kind: when, minutes };
  }
  const clock = /^([01]?\d|2[0-3]):([0-5]\d)$/.exec(time ?? "");
  if (!clock) throw Error("Give `time` as HH:MM, in the time zone of this computer.");
  const daily = { hour: Number(clock[1]), minute: Number(clock[2]) };
  if (when === "daily") return { kind: when, time: daily };
  const wanted = (days ?? []).map((day) => weekdays.indexOf(day.toLowerCase() as "sunday"));
  if (!wanted.length || wanted.includes(-1)) throw Error("Give `days` such as monday and friday.");
  return { kind: when, time: daily, days: wanted };
}
function told(schedule: Schedule) {
  switch (schedule.kind) {
    case "once":
      return { when: "once", at: iso(schedule.at) };
    case "interval":
      return { when: "interval", minutes: schedule.minutes };
    case "daily":
    case "weekly": {
      const { hour, minute } = schedule.time;
      const time = `${String(hour).padStart(2, "0")}:${String(minute).padStart(2, "0")}`;
      return schedule.kind === "daily"
        ? { when: "daily", time }
        : { when: "weekly", time, days: schedule.days.map((day) => weekdays[day]) };
    }
    default:
      return { when: schedule.kind };
  }
}
const summary = (task: ScheduledTask) => ({
  task: task.id,
  name: task.name,
  project: task.project,
  ...told(task.schedule),
  enabled: task.enabled,
  next: task.next === null ? null : iso(task.next),
  provider: task.provider,
  ...(task.model ? { model: task.model } : {}),
  access: task.access,
  ...(task.thread ? { continues: task.thread } : {}),
  prompt: task.prompt,
  ...(task.steps
    ? {
        furtherSteps: task.steps.map((step) =>
          "ask" in step ? "Asks the user: " + step.ask : step.prompt,
        ),
      }
    : {}),
  runs: task.runs.slice(0, 3).map((run) => ({
    started: iso(run.started),
    outcome: run.outcome,
    ...(run.reason ? { reason: run.reason } : {}),
    ...("thread" in run ? { thread: run.thread } : {}),
  })),
});

export function taskTools(deps: Deps): AgentTool[] {
  const { tasks } = deps;
  const at = reach(deps);
  /** The task, if none of its runs may do more than the caller. */
  async function find(id: string, caller: Caller) {
    const task = (await tasks.tasks()).tasks.find((item) => item.id === id);
    if (!task) throw Error("Unknown task. Use an id from list_scheduled_tasks.");
    const modes = [task, ...(task.steps ?? [])].flatMap((step) => ("ask" in step ? [] : step.access));
    const wide = modes.find((access) => !within(access, caller.access));
    if (wide)
      throw Error(`This thread runs in ${caller.access}, so it cannot use a task that runs in ${wide}.`);
    if (task.thread) await at.thread(task.thread, caller);
    return task;
  }
  /** Whether the runs of a task work in the caller's own checkout. */
  async function effect(task: Pick<TaskSettings, "project" | "thread" | "start">, caller: Caller) {
    if (!task.thread && task.start) return "outside" as const;
    const root = task.thread
      ? deps.rootOf(await at.find(task.thread))
      : at.project(task.project, caller).root;
    return root === caller.root ? ("app" as const) : ("outside" as const);
  }

  type Wanted = When &
    Partial<Pick<TaskSettings, "name" | "prompt" | "project" | "provider" | "model" | "access">> & {
      task?: string;
      continueThread?: boolean;
      enabled?: boolean;
    };
  async function settings(args: Wanted, caller: Caller): Promise<TaskSettings> {
    const before = args.task === undefined ? undefined : await find(args.task, caller);
    const schedule = scheduleOf(args) ?? before?.schedule;
    const { prompt = before?.prompt, continueThread } = args;
    if (!prompt?.trim()) throw Error("Give a prompt.");
    if (!schedule) throw Error("Give `when` it runs.");
    if (!isAccess(caller.access)) throw Error("A read-only turn schedules nothing.");
    const provider = args.provider ?? before?.provider ?? caller.provider;
    if (provider !== (before ?? caller).provider && !(await deps.providers())[provider])
      throw Error(providerNames[provider] + " is not installed.");
    const same: Pick<Partial<TaskSettings>, "account" | "model"> = before?.provider === provider
      ? before
      : caller.provider === provider
        ? caller
        : {};
    const access = args.access ?? before?.access ?? caller.access;
    if (!within(access, caller.access))
      throw Error(`This thread runs in ${caller.access}, so its tasks cannot run in ${access}.`);
    const thread = continueThread === undefined ? before?.thread : caller.thread;
    if (continueThread && args.project !== undefined && args.project !== caller.project)
      throw Error("This thread belongs to another project.");
    if (continueThread && before?.steps) throw Error("A task with several steps continues no thread.");
    const project = continueThread ? caller.project : (args.project ?? before?.project);
    const { retries, fresh, start, gate, steps }: Partial<TaskSettings> = before ?? {};
    return {
      ...{ retries, fresh, gate, steps, start: continueThread ? undefined : start },
      createdFrom: before ? before.createdFrom : caller.thread,
      sendMode: before?.sendMode,
      ...(before &&
        provider === before.provider &&
        (args.model ?? before.model) === before.model && {
          effort: before.effort,
          speed: before.speed,
          ultracode: before.ultracode,
        }),
      name: args.name?.trim() || before?.name || prompt.trim().split("\n")[0].slice(0, 60),
      project: at.project(project, caller).id,
      prompt,
      provider,
      ...(same.account === undefined ? {} : { account: same.account }),
      model: args.model ?? same.model ?? "",
      access: heldAccess(provider, access),
      schedule,
      enabled: args.enabled ?? before?.enabled ?? true,
      ...(thread === undefined || continueThread === false ? {} : { thread }),
    };
  }

  return [
    agentTool({
      name: "list_scheduled_tasks",
      description:
        "List the scheduled tasks of W Code with their next run and latest runs. In a scheduled run, do what your prompt says and do not look for your task here.",
      effect: "read",
      fields: {
        project: { type: "string", description: "A project id. Without it, every project." },
      },
      offered: notDelegate,
      async run({ project }, caller) {
        const wanted = project === undefined ? undefined : at.project(project, caller).id;
        const { paused, zone, tasks: all } = await tasks.tasks();
        return {
          zone,
          ...(paused ? { paused: "The user paused all tasks. None starts by itself." } : {}),
          tasks: all.filter((task) => wanted === undefined || task.project === wanted).map(summary),
        };
      },
    }),
    agentTool({
      name: "schedule_task",
      description:
        "Schedule a prompt that W Code gives to an agent later or again and again. Only when the user asked for it. With `task`, change only the given fields of that task; `enabled` false pauses it. Tell the user the next run.",
      effect: async (args, caller) => effect(await settings(args, caller), caller),
      fields: {
        task: taskField,
        name: { type: "string", maxLength: maxTaskName },
        prompt: {
          type: "string",
          maxLength: maxTaskPrompt,
          description: "What a run is told. It sees nothing else, unless it continues this thread.",
        },
        when: { type: "string", enum: kinds, description: "manual: only when someone starts it." },
        at: { type: "string", description: "For once: an ISO time with a time zone." },
        minutes: { type: "integer", minimum: minIntervalMinutes, maximum: maxIntervalMinutes },
        time: { type: "string", description: "For daily and weekly: HH:MM on this computer." },
        days: {
          type: "array",
          items: { type: "string" },
          maxItems: 7,
          description: weekdays.join(", "),
        },
        project: { type: "string", description: "A project id. Default: yours." },
        provider: { type: "string", enum: cliProviders },
        model: { type: "string", maxLength: 200, description: "A model ID from list_models." },
        access: {
          type: "string",
          enum: accessModes,
          description: "Permission mode of the runs. Default: yours. It cannot allow more than yours.",
        },
        continueThread: {
          type: "boolean",
          description: "Each run continues this thread. Otherwise each starts a new one.",
        },
        enabled: { type: "boolean" },
      },
      offered: notDelegate,
      check: settings,
      async run(args, caller) {
        const known = new Set((await tasks.tasks()).tasks.map((task) => task.id));
        const saved = await tasks.saveTask(await settings(args, caller), args.task);
        const task = saved.tasks.find((item) =>
          args.task === undefined ? !known.has(item.id) : item.id === args.task,
        );
        return {
          ...summary(task!),
          zone: saved.zone,
          ...(saved.paused ? { paused: "The user paused all tasks. None starts by itself." } : {}),
        };
      },
    }),
    agentTool({
      name: "run_scheduled_task",
      description:
        "Run a scheduled task once, now. Its schedule stays. The result means that it started, not that it is done.",
      effect: async ({ task }, caller) => effect(await find(task, caller), caller),
      fields: { task: taskField },
      required: ["task"],
      offered: notDelegate,
      check: ({ task }, caller) => find(task, caller),
      async run({ task: id }, caller) {
        await find(id, caller);
        const { tasks: after } = await tasks.runTask(id);
        return { task: id, run: summary(after.find((task) => task.id === id)!).runs[0] };
      },
    }),
    agentTool({
      name: "delete_scheduled_task",
      description:
        "Delete a scheduled task. Threads it started stay. To pause it, use schedule_task with `enabled` false.",
      effect: async ({ task }, caller) => effect(await find(task, caller), caller),
      fields: { task: taskField },
      required: ["task"],
      offered: notDelegate,
      check: ({ task }, caller) => find(task, caller),
      async run({ task: id }, caller) {
        const { name } = await find(id, caller);
        await tasks.removeTask(id);
        return { deleted: name };
      },
    }),
  ];
}
