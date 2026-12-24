import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, Project, Thread, WireEvent } from "../../protocol";
import type { TaskSettings } from "../../tasks";
import { scheduledTasks } from "./tasks";
import { maxPerMinute, maxWebhookBody } from "./webhooks";

const start = Date.parse("2026-07-01T08:00:00Z");
const MINUTE = 60000;
type Ending = Extract<WireEvent, { type: "error" | "end" }>;

let orbit: Project;
let open: { close(): void }[] = [];
beforeEach(async () => {
  const root = await mkdtemp(join(tmpdir(), "wcb-hooks-"));
  orbit = { id: root, root, name: "orbit" };
});
afterEach(async () => {
  for (const item of open) item.close();
  open = [];
  await rm(orbit.root, { recursive: true, force: true });
});

function session(db = new Database(":memory:")) {
  const world = { time: start, started: [] as Job[], threads: [] as Thread[], busy: new Set<string>() };
  const endings: ((event: Ending) => void)[] = [];
  const tasks = scheduledTasks(db, {
    clock: { now: () => world.time, zone: () => "UTC", after: () => () => {} },
    projects: () => [orbit],
    providers: async () => ({ codex: true, claude: true }),
    async start(job, claim) {
      db.transaction(claim)();
      world.started.push(job);
      return { done: new Promise<Ending>((resolve) => endings.push(resolve)) };
    },
    async thread(id) {
      const thread = world.threads.find((item) => item.id === id);
      return thread && { thread, workspace: orbit.root };
    },
    busy: (thread) => world.busy.has(thread),
    stop() {},
    place: () => Promise.reject(Error("unused")),
  });
  open.push(tasks);
  return {
    world,
    scheduler: tasks,
    ...tasks.methods,
    /** Waits for the scheduler to report changes until `done` holds. */
    async settled(done: () => boolean) {
      for (let seen = -1; !done();) seen = await tasks.until(seen);
    },
    finish: (index: number) => endings[index]({ type: "end", value: "" }),
    async runs() {
      return (await tasks.methods.tasks()).tasks[0].runs;
    },
    post: (url: string, body: unknown, init: RequestInit = {}) =>
      tasks.webhook(
        new Request(url, {
          method: "POST",
          body: typeof body === "string" ? body : JSON.stringify(body),
          ...init,
        }),
      ),
  };
}
const task = (patch: Partial<TaskSettings> = {}, perHour = 10): TaskSettings => ({
  name: "Triage issues",
  prompt: "Triage {{body.title}}",
  project: orbit.id,
  provider: "claude",
  model: "",
  access: "approval-required",
  schedule: { kind: "webhook", perHour },
  enabled: true,
  ...patch,
});
async function hooked(s: ReturnType<typeof session>, settings = task()) {
  const { tasks } = await s.saveTask(settings);
  const { id } = tasks[0];
  return { id, ...(await s.taskWebhook(id)) };
}

test("a request to the address starts a run with its text in the prompt", async () => {
  const s = session();
  const { id, url } = await hooked(s);
  // Over the real loopback listener.
  const response = await fetch(url, { method: "POST", body: JSON.stringify({ title: "Crash" }) });
  expect(response.status).toBe(202);
  await s.settled(() => s.world.started.length === 1);
  expect(s.world.started[0]).toMatchObject({ access: "approval-required", workspace: orbit.root });
  expect(s.world.started[0].prompt).toMatch(/^Triage <webhook-data-[\w-]+>Crash<\/webhook-data-/);
  const [run] = await s.runs();
  expect(run).toMatchObject({ outcome: "running", webhook: true });
  expect(run.slot).toBeUndefined();
  // The list never carries the secret, and only a request runs the task.
  expect(JSON.stringify(await s.tasks())).not.toContain(url.split("/").at(-1)!);
  expect(s.runTask(id)).rejects.toThrow("This task runs when its webhook gets a request.");
});

test("only the current secret of the task lets a request in", async () => {
  const s = session();
  const { id, url } = await hooked(s);
  expect(new URL(url).hostname).toBe("127.0.0.1");
  expect(url.split("/").at(-1)!.length).toBe(43);
  const wrong = [
    url + "x",
    url.slice(0, -1),
    url.replace(id, "other"),
    url + "/more",
    url.replace(/[^/]+$/, ""),
  ];
  for (const address of wrong) expect((await s.post(address, {})).status).toBe(404);
  const read = await s.scheduler.webhook(new Request(url));
  expect([read.status, read.headers.get("allow")]).toEqual([405, "POST"]);

  const replaced = await s.taskWebhook(id, true);
  expect(replaced.url).not.toBe(url);
  expect((await s.post(url, {})).status).toBe(404);
  expect((await s.post(replaced.url, { title: "New" })).status).toBe(202);

  // The address goes with the webhook, and a new one has another secret.
  await s.saveTask(task({ schedule: { kind: "interval", minutes: 30 } }), id);
  expect((await s.post(replaced.url, {})).status).toBe(404);
  expect(s.taskWebhook(id)).rejects.toThrow("This task has no webhook.");
  expect(fetch(replaced.url, { method: "POST" })).rejects.toThrow();
  await s.saveTask(task(), id);
  const again = await s.taskWebhook(id);
  expect(again.url).not.toBe(replaced.url);
  await s.removeTask(id);
  expect((await s.post(again.url, {})).status).toBe(404);
});

test("requests are limited in size, rate and runs an hour", async () => {
  const s = session();
  const { url } = await hooked(s, task({}, 2));
  expect((await s.post(url, "x".repeat(maxWebhookBody + 1))).status).toBe(413);
  // A body sent in pieces carries no length.
  const endless = new ReadableStream({ pull: (stream) => stream.enqueue(new Uint8Array(65536)) });
  expect((await s.post(url, "", { body: endless })).status).toBe(413);
  expect((await s.post(url, { title: "x".repeat(200000) })).status).toBe(413);

  for (const title of ["one", "two"]) expect((await s.post(url, { title })).status).toBe(202);
  const over = await s.post(url, { title: "three" });
  expect([over.status, over.headers.get("retry-after")]).toEqual([429, "3600"]);
  for (let sent = 6; sent < maxPerMinute; sent++) await s.post(url, {});
  // The refusals share one row, so they do not push the runs out of the list.
  expect((await s.runs()).map((run) => run.outcome)).toEqual([
    "skipped",
    "waiting",
    "running",
    "skipped",
  ]);
  s.world.time += 20000;
  const flood = await s.post(url, {});
  expect([flood.status, flood.headers.get("retry-after")]).toEqual([429, "40"]);

  s.world.time = start + 61 * MINUTE;
  expect((await s.post(url, { title: "later" })).status).toBe(202);
});

test("deliveries run one at a time, in order, and only a few wait", async () => {
  const s = session();
  const { url } = await hooked(s, task({}, 60));
  for (let n = 1; n <= 6; n++) expect((await s.post(url, { title: "issue " + n })).status).toBe(202);
  // One runs and five wait.
  expect((await s.post(url, { title: "issue 7" })).status).toBe(429);
  for (let n = 0; n < 6; n++) {
    await s.settled(() => s.world.started.length === n + 1);
    expect(s.world.started[n].prompt).toContain(">issue " + (n + 1) + "<");
    s.finish(n);
  }
  await s.settled(() => s.world.started.length === 6);
  expect((await s.runs()).filter((run) => run.outcome === "waiting")).toEqual([]);
});

test("a task that is off, paused or not asked for starts nothing", async () => {
  const s = session();
  const only = { path: "body.action", values: ["opened"] };
  const settings = task({ schedule: { kind: "webhook", perHour: 10, only } });
  const { id, url } = await hooked(s, settings);
  expect((await s.post(url, { action: "closed" })).status).toBe(200);
  await s.pauseTasks(true);
  expect((await s.post(url, { action: "opened" })).status).toBe(409);
  await s.pauseTasks(false);
  await s.saveTask({ ...settings, enabled: false }, id);
  expect((await s.post(url, { action: "opened" })).status).toBe(409);
  expect(await s.runs()).toEqual([]);
  await s.saveTask(settings, id);
  expect((await s.post(url, { action: "opened" })).status).toBe(202);

  // A delivery that waited is dropped when the task was paused meanwhile.
  await s.settled(() => s.world.started.length === 1);
  await s.post(url, { action: "opened" });
  await s.pauseTasks(true);
  s.finish(0);
  for (let seen = -1; (await s.runs())[0].outcome === "waiting";) seen = await s.scheduler.until(seen);
  expect((await s.runs())[0]).toMatchObject({ outcome: "skipped", webhook: true });
  expect(s.world.started.length).toBe(1);
});

test("the address outlives a restart, and says so when its port is taken", async () => {
  const db = new Database(":memory:");
  const first = session(db);
  const { id, url, note } = await hooked(first);
  expect(note).toBeUndefined();
  await first.post(url, { title: "one" });
  await first.settled(() => first.world.started.length === 1);
  await first.post(url, { title: "two" });
  first.scheduler.close();
  await expect(fetch(url, { method: "POST" })).rejects.toThrow();

  // Deliveries that waited are not repeated. A sender got its answer long ago.
  const second = session(db);
  expect(await second.taskWebhook(id)).toEqual({ url });
  expect((await second.runs()).map((run) => run.outcome)).toEqual(["skipped", "interrupted"]);
  second.scheduler.close();

  const port = +new URL(url).port;
  const other = Bun.serve({ hostname: "127.0.0.1", port, fetch: () => new Response("other") });
  try {
    const third = session(db);
    const moved = await third.taskWebhook(id);
    expect(new URL(moved.url).port).not.toBe(String(port));
    expect(moved.note).toContain(`port ${port}`);
    expect((await fetch(moved.url, { method: "POST", body: "{}" })).status).toBe(202);
  } finally {
    await other.stop(true);
  }
});
