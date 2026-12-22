import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, mkdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, Project, Thread, WireEvent } from "../protocol";
import type { TaskSettings } from "../tasks";
import { scheduledTasks } from "./tasks";

const at = (iso: string) => Date.parse(iso);
const MINUTE = 60000;
const start = at("2026-07-01T08:00:00Z");
type Ending = Extract<WireEvent, { type: "error" | "end" }>;

let folder: string;
let orbit: Project;
let comet: Project;
let open: { close(): void }[] = [];
beforeEach(async () => {
  folder = await mkdtemp(join(tmpdir(), "wcb-tasks-"));
  for (const name of ["orbit", "comet"]) await mkdir(join(folder, name));
  orbit = { id: join(folder, "orbit"), root: join(folder, "orbit"), name: "orbit" };
  comet = { id: join(folder, "comet"), root: join(folder, "comet"), name: "comet" };
});
afterEach(async () => {
  for (const item of open) item.close();
  open = [];
  await rm(folder, { recursive: true, force: true });
});

// One scheduler on a database, with a clock the test moves and turns the test ends.
function session(db = new Database(":memory:"), time = start) {
  const world = {
    time,
    zone: "UTC",
    projects: [orbit, comet],
    providers: { codex: true, claude: true },
    /** The provider check waits for this. */
    checking: undefined as Promise<void> | undefined,
    /** How long the timer was set for, or undefined when none is set. */
    delay: undefined as number | undefined,
    started: [] as Job[],
    /** Turns that are asked for hang before anything is saved, as when the app dies there. */
    stuck: false,
  };
  let wake: (() => void) | undefined;
  const endings = new Map<string, (event: Ending) => void>();
  const tasks = scheduledTasks(db, {
    clock: {
      now: () => world.time,
      zone: () => world.zone,
      after(ms, run) {
        wake = run;
        world.delay = ms;
        return () => {
          wake = undefined;
          world.delay = undefined;
        };
      },
    },
    projects: () => world.projects,
    async providers() {
      await world.checking;
      return world.providers;
    },
    async start(job, claim) {
      if (world.stuck) await new Promise(() => {});
      db.transaction(claim)();
      world.started.push(job);
      return { done: new Promise<Ending>((resolve) => endings.set(job.id, resolve)) };
    },
  });
  open.push(tasks);
  open.push(db);
  let seen = 0;
  return {
    world,
    scheduler: tasks,
    ...tasks.methods,
    /**
     * Moves the clock and lets the timer fire. It resolves once the scheduler reports a change
     * and `done` holds, or at once when `done` is false because nothing is expected to change.
     */
    async advance(to: number, done?: (() => boolean) | false) {
      world.time = to;
      seen = await tasks.until(-1);
      const fire = wake;
      wake = undefined;
      world.delay = undefined;
      fire?.();
      if (done === false) return;
      do seen = await tasks.until(seen);
      while (done && !done());
    },
    async finish(job: Job, event: Ending = { type: "end", value: "" }) {
      seen = await tasks.until(-1);
      endings.get(job.id)!(event);
      seen = await tasks.until(seen);
    },
    async only() {
      const { tasks: listed } = await tasks.methods.tasks();
      expect(listed.length).toBe(1);
      return listed[0];
    },
  };
}
const task = (patch: Partial<TaskSettings> = {}): TaskSettings => ({
  name: "Morning review",
  prompt: "Review the open pull requests.",
  project: orbit.id,
  provider: "claude",
  model: "claude-test-1",
  access: "auto-accept-edits",
  schedule: { kind: "interval", minutes: 30 },
  enabled: true,
  ...patch,
});
const daily: TaskSettings["schedule"] = { kind: "daily", time: { hour: 9, minute: 0 } };

test("a due task starts one turn in a new thread of its project", async () => {
  const s = session();
  expect(s.world.delay).toBeUndefined();
  const saved = await s.saveTask(task());
  expect(saved.tasks[0].next).toBe(start + 30 * MINUTE);
  // The timer never sleeps past its heartbeat, so a changed clock is noticed.
  expect(s.world.delay).toBe(30000);
  await s.advance(start + 29 * MINUTE, false);
  expect(s.world.started).toEqual([]);
  await s.advance(start + 30 * MINUTE);
  expect(s.world.started).toEqual([
    {
      id: expect.any(String),
      turnId: expect.any(String),
      workspace: orbit.root,
      provider: "claude",
      model: "claude-test-1",
      access: "auto-accept-edits",
      prompt: "Review the open pull requests.",
      userText: "Review the open pull requests.",
      prepareWorkspace: true,
    },
  ]);
  const [job] = s.world.started;
  const listed = await s.only();
  expect(listed.next).toBe(start + 60 * MINUTE);
  expect(listed.runs).toEqual([
    {
      id: expect.any(Number),
      slot: start + 30 * MINUTE,
      started: start + 30 * MINUTE,
      outcome: "running",
      thread: job.id,
    },
  ]);
  const unsaved = s.scheduler.unsaved([orbit]);
  expect(unsaved).toMatchObject([
    {
      id: job.id,
      project: orbit.id,
      title: "Morning review",
      scheduled: "Morning review",
      provider: "claude",
      model: "claude-test-1",
      access: "auto-accept-edits",
      unread: true,
      messages: [],
    },
  ]);
  expect(s.scheduler.unsaved([comet])).toEqual([]);
  await s.finish(job);
  expect((await s.only()).runs).toMatchObject([{ outcome: "completed", thread: job.id }]);
  // The thread is handed over until a saved state holds it, and not after.
  s.scheduler.delivered(unsaved as Thread[]);
  expect(s.scheduler.unsaved([orbit])).toEqual([]);
});

test("a failed or stopped turn shows on its run", async () => {
  const s = session();
  await s.saveTask(task());
  await s.advance(start + 30 * MINUTE);
  await s.finish(s.world.started[0], { type: "error", value: "The CLI exited with code 1." });
  await s.advance(start + 60 * MINUTE);
  await s.finish(s.world.started[1], { type: "error", value: "Stopped", stoppedByUser: true });
  expect((await s.only()).runs).toMatchObject([
    { outcome: "stopped", reason: "Stopped" },
    { outcome: "failed", reason: "The CLI exited with code 1." },
  ]);
});

test("a run is not repeated after a restart in the same slot", async () => {
  const db = new Database(join(folder, "state.sqlite"));
  const first = session(db);
  await first.saveTask(task());
  await first.advance(start + 30 * MINUTE);
  expect(first.world.started.length).toBe(1);
  first.scheduler.close();

  // The app comes back seconds later, still inside the same half hour.
  const second = session(db, start + 30 * MINUTE + 5000);
  await second.advance(second.world.time, false);
  expect(second.world.started).toEqual([]);
  const listed = await second.only();
  expect(listed.runs).toMatchObject([
    { slot: start + 30 * MINUTE, outcome: "interrupted", thread: first.world.started[0].id },
  ]);
  expect(listed.next).toBe(start + 60 * MINUTE);
  // The thread it created is still handed over.
  expect(second.scheduler.unsaved([orbit])).toMatchObject([{ id: first.world.started[0].id }]);
  await second.advance(start + 60 * MINUTE);
  expect(second.world.started.length).toBe(1);
  expect((await second.only()).runs.length).toBe(2);
});

test("a run the app died before starting is still owed after a restart", async () => {
  const db = new Database(join(folder, "state.sqlite"));
  const first = session(db);
  await first.saveTask(task());
  first.world.stuck = true;
  await first.advance(start + 30 * MINUTE, false);
  first.scheduler.close();
  expect((await first.only()).runs).toEqual([]);

  const second = session(db, start + 30 * MINUTE + 5000);
  await second.advance(second.world.time);
  expect(second.world.started.length).toBe(1);
  expect((await second.only()).runs).toMatchObject([{ slot: start + 30 * MINUTE, outcome: "running" }]);
});

test("runs missed while the app was closed follow the rule of their schedule", async () => {
  const db = new Database(join(folder, "state.sqlite"));
  const first = session(db);
  await first.saveTask(task({ name: "Daily", schedule: daily }));
  await first.saveTask(task({ name: "Every half hour" }));
  await first.saveTask(
    task({ name: "Once", schedule: { kind: "once", at: at("2026-07-01T08:15:00Z") } }),
  );
  first.scheduler.close();

  // Closed from 08:00 to 11:40: one daily run, seven half hours and the one-off passed.
  const back = at("2026-07-01T11:40:00Z");
  const second = session(db, back);
  await second.advance(back, () => second.world.started.length === 2);
  const titles = second.scheduler.unsaved([orbit]).map((thread) => thread.title);
  expect(titles.sort()).toEqual(["Every half hour", "Once"]);
  const { tasks: listed } = await second.tasks();
  expect(listed.map((item) => [item.name, item.next, item.runs.map((run) => run.outcome)])).toEqual([
    ["Daily", at("2026-07-02T09:00:00Z"), ["skipped"]],
    ["Every half hour", at("2026-07-01T12:00:00Z"), ["running"]],
    ["Once", null, ["running"]],
  ]);
  expect(listed[0].runs[0]).toMatchObject({
    slot: at("2026-07-01T09:00:00Z"),
    reason: "W Code was closed or scheduled tasks were paused at that time.",
  });
  // Nothing else is owed at the same moment.
  await second.advance(back, false);
  expect(second.world.started.length).toBe(2);
  second.scheduler.close();

  // Closed across the next daily run too, and back five minutes into the one after.
  const third = session(db, at("2026-07-03T09:05:00Z"));
  await third.advance(third.world.time);
  const [again] = (await third.tasks()).tasks;
  expect(again.runs.map((run) => [run.slot, run.outcome])).toEqual([
    [at("2026-07-03T09:00:00Z"), "running"],
    [at("2026-07-01T09:00:00Z"), "skipped"],
  ]);
});

test("a run is skipped with its reason when the project or the provider is not there", async () => {
  const s = session();
  await s.saveTask(task());
  const skipped = async (minutes: number, reason: string) => {
    await s.advance(start + minutes * MINUTE);
    const [run] = (await s.only()).runs;
    expect(run).toEqual({
      id: expect.any(Number),
      slot: start + minutes * MINUTE,
      started: start + minutes * MINUTE,
      outcome: "skipped",
      reason,
    });
    // The slot is settled: the same moment owes nothing more.
    await s.advance(start + minutes * MINUTE, false);
    expect((await s.only()).runs[0]).toEqual(run);
  };
  s.world.projects = [{ ...orbit, archived: true }, comet];
  await skipped(30, "The project is archived.");
  s.world.projects = [comet];
  await skipped(60, "The project is no longer in the list.");
  s.world.projects = [orbit, comet];
  s.world.providers = { codex: true, claude: false };
  await skipped(90, "Claude Code is not installed.");
  s.world.providers = { codex: true, claude: true };
  await rm(orbit.root, { recursive: true });
  await skipped(120, "The project folder is missing.");
  expect(s.world.started).toEqual([]);

  await mkdir(orbit.root);
  await s.advance(start + 150 * MINUTE);
  expect(s.world.started.length).toBe(1);
  await skipped(180, "The previous run was still working.");
  await s.finish(s.world.started[0]);
  await s.advance(start + 210 * MINUTE);
  expect(s.world.started.length).toBe(2);
});

test("a run that stays open keeps every later run from starting", async () => {
  const s = session();
  await s.saveTask(task());
  await s.advance(start + 30 * MINUTE);
  // More skipped runs than the history keeps.
  for (let slot = 2; slot <= 40; slot++) await s.advance(start + slot * 30 * MINUTE);
  expect(s.world.started.length).toBe(1);
  expect((await s.only()).runs[0]).toMatchObject({
    outcome: "skipped",
    reason: "The previous run was still working.",
  });
  await s.finish(s.world.started[0]);
  await s.advance(start + 41 * 30 * MINUTE);
  expect(s.world.started.length).toBe(2);
  expect((await s.only()).runs.map((run) => run.outcome).slice(0, 2)).toEqual(["running", "skipped"]);
});

test("nothing runs while tasks are paused, and a disabled task never runs", async () => {
  const s = session();
  await s.saveTask(task());
  await s.saveTask(task({ name: "Off", enabled: false }));
  expect((await s.pauseTasks(true)).paused).toBeTrue();
  expect(s.world.delay).toBeUndefined();
  await s.advance(start + 100 * MINUTE, false);
  expect(s.world.started).toEqual([]);

  // Back on, the half hours that passed count as one late run. The disabled task stays quiet.
  expect((await s.pauseTasks(false)).paused).toBeFalse();
  expect(s.world.delay).toBe(0);
  await s.advance(start + 100 * MINUTE);
  expect(s.world.started.length).toBe(1);
  const { tasks: listed } = await s.tasks();
  expect(listed.map((item) => [item.name, item.next, item.runs.length])).toEqual([
    ["Morning review", start + 120 * MINUTE, 1],
    ["Off", null, 0],
  ]);

  // Switched on, it counts from now. The runs it passed while off stay passed.
  const off = listed[1];
  const on = await s.saveTask({ ...task({ name: "Off" }), enabled: true }, off.id);
  expect(on.tasks[1].next).toBe(start + 130 * MINUTE);
  await s.advance(start + 101 * MINUTE, false);
  expect(s.world.started.length).toBe(1);
});

test("a task switched off or paused while its run was being checked does not start", async () => {
  const s = session();
  const saved = await s.saveTask(task());
  let release = () => {};
  s.world.checking = new Promise<void>((resolve) => (release = resolve));
  await s.advance(start + 30 * MINUTE, false);
  await s.saveTask({ ...task(), enabled: false }, saved.tasks[0].id);
  const version = await s.scheduler.until(-1);
  release();
  await s.scheduler.until(version);
  expect(s.world.started).toEqual([]);
  expect((await s.only()).runs).toEqual([]);
});

test("Run now starts a run at once and leaves the schedule alone", async () => {
  const s = session();
  const saved = await s.saveTask(task({ schedule: daily, enabled: false }));
  await s.pauseTasks(true);
  s.world.time = start + 5 * MINUTE;
  const after = await s.runTask(saved.tasks[0].id);
  expect(s.world.started.length).toBe(1);
  expect(after.tasks[0].runs).toEqual([
    {
      id: expect.any(Number),
      started: start + 5 * MINUTE,
      outcome: "running",
      thread: s.world.started[0].id,
    },
  ]);
  expect(after.tasks[0].next).toBeNull();
  // An archived project is refused the same way as on a schedule.
  await s.finish(s.world.started[0]);
  s.world.projects = [{ ...orbit, archived: true }];
  const refused = await s.runTask(saved.tasks[0].id);
  expect(refused.tasks[0].runs[0]).toMatchObject({
    outcome: "skipped",
    reason: "The project is archived.",
  });
  expect(s.world.started.length).toBe(1);
  expect(s.runTask("missing")).rejects.toThrow("This task no longer exists.");
});

test("a clock or time zone change never starts a burst of runs", async () => {
  const s = session();
  await s.saveTask(task({ name: "Daily", schedule: daily }));
  await s.saveTask(task({ name: "Every five minutes", schedule: { kind: "interval", minutes: 5 } }));
  await s.saveTask(
    task({
      name: "Weekdays",
      schedule: { kind: "weekly", time: { hour: 9, minute: 0 }, days: [1, 2, 3, 4, 5] },
    }),
  );
  // Six weeks ahead, on a Wednesday afternoon.
  const ahead = at("2026-08-12T15:00:00Z");
  await s.advance(ahead, () => s.world.started.length === 1);
  await s.advance(ahead, false);
  expect(s.world.started.length).toBe(1);
  let listed = (await s.tasks()).tasks;
  expect(listed.map((item) => item.runs.map((run) => run.outcome))).toEqual([
    ["skipped"],
    ["running"],
    ["skipped"],
  ]);
  // Set back to where it was, nothing runs again.
  await s.advance(start, false);
  await s.advance(start + 60 * MINUTE, false);
  expect(s.world.started.length).toBe(1);

  // The computer moves from UTC to Tokyo, where 09:00 of 13 August comes nine hours sooner.
  await s.finish(s.world.started[0]);
  s.world.time = ahead;
  s.world.zone = "Asia/Tokyo";
  listed = (await s.tasks()).tasks;
  expect(listed.map((item) => item.next)).toEqual([
    at("2026-08-13T00:00:00Z"),
    ahead + 5 * MINUTE,
    at("2026-08-13T00:00:00Z"),
  ]);
  expect(listed.every((item) => item.runs.length === 1)).toBeTrue();
  expect((await s.tasks()).zone).toBe("Asia/Tokyo");
});

test("saving keeps a task's place in its schedule unless the schedule changes", async () => {
  const s = session();
  const saved = await s.saveTask(task());
  const { id } = saved.tasks[0];
  s.world.time = start + 10 * MINUTE;
  const renamed = await s.saveTask(task({ name: "Evening review", access: "full-access" }), id);
  expect(renamed.tasks).toMatchObject([
    { id, name: "Evening review", access: "full-access", next: start + 30 * MINUTE },
  ]);
  const hourly = await s.saveTask(task({ schedule: { kind: "interval", minutes: 60 } }), id);
  expect(hourly.tasks[0].next).toBe(start + 70 * MINUTE);

  expect(s.saveTask(task({ schedule: { kind: "once", at: start } }))).rejects.toThrow(
    "The run time has passed. Pick a time in the future.",
  );
  expect(s.saveTask(task({ project: join(folder, "elsewhere") }))).rejects.toThrow("Choose a project.");
  expect(s.saveTask(task({ name: " " }))).rejects.toThrow("Enter a name.");
  expect(s.saveTask(task({ schedule: { kind: "interval", minutes: 0 } }))).rejects.toThrow(
    "Choose when the task runs.",
  );
  expect(s.saveTask(task(), "missing")).rejects.toThrow("This task no longer exists.");
  expect((await s.tasks()).tasks.length).toBe(1);

  expect((await s.removeTask(id)).tasks).toEqual([]);
  expect(s.world.delay).toBeUndefined();
});

test("a custom frontend has no scheduled tasks", async () => {
  const db = new Database(":memory:");
  open.push(db);
  const tasks = scheduledTasks(db, {
    frontend: "custom",
    projects: () => [orbit],
    providers: async () => ({ codex: true, claude: true }),
    start: async () => {
      throw Error("never");
    },
  });
  expect(tasks.methods.tasks()).rejects.toThrow("Scheduled tasks need the built-in workbench.");
  expect(tasks.unsaved([orbit])).toEqual([]);
  expect(db.query("SELECT name FROM sqlite_master").all()).toEqual([]);
});
