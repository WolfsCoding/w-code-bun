import { expect, test } from "bun:test";
import type { Project, Thread } from "@w-code/contracts";
import { parseTask, type ScheduledTask } from "@w-code/tasks";
import type { ThreadEdits } from "../threads/threadEdits";
import type { AgentTool, Caller } from "./agentServer";
import { taskTools } from "./taskTools";

const caller = {
  ...{ thread: "mine", turn: "1", project: "p", root: "/p", provider: "claude", model: "opus" },
  ...{ access: "auto", delegate: false },
} as Caller;
const task = (id: string, patch: Partial<ScheduledTask> = {}): ScheduledTask => ({
  ...{ id, name: id, project: "p", prompt: "Look", provider: "claude", model: "", access: "auto" },
  ...{ schedule: { kind: "manual" }, enabled: true, next: null, runs: [] },
  ...patch,
});
function setup(...saved: ScheduledTask[]) {
  let all = saved;
  const ran: string[] = [];
  const list = () => ({ paused: false, zone: "Europe/Berlin", tasks: all });
  const thread = (id: string, patch: object = {}) =>
    ({ id, project: "p", access: "auto", ...patch }) as Thread;
  const tools = new Map<string, AgentTool>(
    taskTools({
      edits: {} as ThreadEdits,
      read: async () => [
        thread("mine"),
        thread("wide", { access: "full-access" }),
        thread("tree", { worktree: "/tree" }),
      ],
      projects: () =>
        [
          { id: "p", root: "/p" },
          { id: "q", root: "/q" },
        ] as Project[],
      rootOf: (item) => item.worktree ?? "/" + item.project,
      running: () => false,
      providers: async () => ({ claude: true }),
      tasks: {
        tasks: async () => list(),
        async saveTask(input, id) {
          const next = { ...task(id ?? "new"), ...parseTask(input) };
          all = id ? all.map((item) => (item.id === id ? next : item)) : [...all, next];
          return list();
        },
        async removeTask(id) {
          all = all.filter((item) => item.id !== id);
          return list();
        },
        async runTask(id) {
          ran.push(id);
          return list();
        },
      },
    }).map((tool) => [tool.name, tool]),
  );
  return {
    ran,
    all: () => all,
    async effect(name: string, args: object) {
      const { effect } = tools.get(name)!;
      return (effect as (args: object, caller: Caller) => Promise<string>)(args, caller);
    },
    async call(name: string, args: object, from = caller): Promise<any> {
      const tool = tools.get(name)!;
      await tool.check?.(args as never, from);
      return tool.run(args as never, from, new AbortController().signal);
    },
  };
}
const daily = { prompt: "Check the builds\nand tell me", when: "daily", time: "9:05" };

test("a task takes over what the calling thread has", async () => {
  const { call, all } = setup();
  const saved = await call("schedule_task", daily);
  expect(saved).toMatchObject({ task: "new", when: "daily", time: "09:05", zone: "Europe/Berlin" });
  expect(all()[0]).toMatchObject({
    ...{ name: "Check the builds", project: "p", provider: "claude", model: "opus", access: "auto" },
    schedule: { kind: "daily", time: { hour: 9, minute: 5 } },
  });
  expect(all()[0]).not.toHaveProperty("thread");
});

test("each kind of schedule needs its own time", async () => {
  const { call, all } = setup();
  const prompt = "x";
  await call("schedule_task", { ...daily, when: "weekly", days: ["Friday", "monday"] });
  expect(all()[0].schedule).toMatchObject({ kind: "weekly", days: [1, 5] });
  const wrong: [object, string][] = [
    [{ prompt }, "Give `when`"],
    [{ prompt, time: "09:00" }, "Give `when` with"],
    [{ prompt, when: "once", at: "2999-01-01T10:00" }, "time zone"],
    [{ prompt, when: "interval" }, "minutes"],
    [{ prompt, when: "daily", time: "25:00" }, "HH:MM"],
    [{ prompt, when: "weekly", time: "10:00", days: ["someday"] }, "days"],
    [{ when: "manual" }, "Give a prompt"],
    [{ prompt, when: "manual", provider: "codex" }, "not installed"],
  ];
  for (const [args, message] of wrong) expect(call("schedule_task", args)).rejects.toThrow(message);
});

test("a change keeps every field it does not name, also those only Settings can make", async () => {
  const webhook = { kind: "webhook", perHour: 4 } as const;
  const steps = [{ prompt: "Then", provider: "claude" as const, model: "", access: "auto" as const }];
  const daily = { kind: "daily" as const, time: { hour: 9, minute: 0 } };
  const guarded = { schedule: daily, gate: "test -f go", start: { kind: "worktree" as const } };
  const asking = { ...guarded, steps: [{ ask: "Go on?", choices: ["Yes"] }], retries: 2 };
  const { call, all } = setup(
    task("a", { schedule: webhook, steps, account: "work" }),
    task("b", asking),
  );
  await call("schedule_task", { task: "b", name: "Renamed" });
  expect(all()[1]).toMatchObject({ ...asking, name: "Renamed" });
  await call("schedule_task", { task: "a", enabled: false });
  expect(all()[0]).toMatchObject({ schedule: webhook, steps, account: "work", enabled: false });
  expect(call("schedule_task", { task: "a", continueThread: true })).rejects.toThrow("several steps");
});

test("runs can continue this thread, and stop doing so", async () => {
  const { call, all } = setup();
  await call("schedule_task", { ...daily, continueThread: true });
  expect(all()[0].thread).toBe("mine");
  await call("schedule_task", { task: "new", prompt: "Other" });
  expect(all()[0]).toMatchObject({ prompt: "Other", thread: "mine" });
  await call("schedule_task", { task: "new", continueThread: false });
  expect(all()[0]).not.toHaveProperty("thread");
});

test("no task that may do more than the caller is made, changed, run or deleted", async () => {
  const wide = { prompt: "x", provider: "claude", model: "", access: "full-access" } as const;
  const { call, ran, all } = setup(
    task("full", { access: "full-access" }),
    task("step", { steps: [wide] }),
    task("bound", { thread: "wide" }),
  );
  expect(call("schedule_task", { ...daily, access: "full-access" })).rejects.toThrow("cannot run in");
  for (const id of ["full", "step", "bound"]) {
    expect(call("schedule_task", { task: id, enabled: false })).rejects.toThrow("cannot use");
    expect(call("run_scheduled_task", { task: id })).rejects.toThrow("cannot use");
    expect(call("delete_scheduled_task", { task: id })).rejects.toThrow("cannot use");
  }
  expect(ran).toEqual([]);
  expect(all()).toHaveLength(3);
});

test("a task that runs in another folder asks for more", async () => {
  const { effect, call, ran, all } = setup(task("here"), task("tree", { thread: "tree" }));
  expect(await effect("schedule_task", daily)).toBe("app");
  expect(await effect("schedule_task", { ...daily, project: "q" })).toBe("outside");
  expect(await effect("run_scheduled_task", { task: "here" })).toBe("app");
  expect(await effect("run_scheduled_task", { task: "tree" })).toBe("outside");
  await call("run_scheduled_task", { task: "here" });
  expect(ran).toEqual(["here"]);
  expect(await call("delete_scheduled_task", { task: "here" })).toEqual({ deleted: "here" });
  expect(all().map((item) => item.id)).toEqual(["tree"]);
});
