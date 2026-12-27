import { afterEach, beforeEach, expect, test } from "bun:test";
import { Database } from "bun:sqlite";
import { createHmac } from "node:crypto";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Job, Project, Thread, WireEvent } from "@w-code/contracts";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import type { TaskSettings } from "@w-code/tasks";
import type { Schedule } from "@w-code/tasks/schedule";
import { scheduledTasks } from "./tasks";
import { maxLoggedBody } from "./webhookLog";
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
  const world = {
    time: start,
    started: [] as Job[],
    threads: [] as Thread[],
    busy: new Set<string>(),
    installed: true,
    wake: () => {},
    kept: new Map<string, SecretStore>(),
  };
  const endings: ((event: Ending) => void)[] = [];
  const tasks = scheduledTasks(db, {
    clock: {
      now: () => world.time,
      zone: () => "UTC",
      after: (_, wake) => {
        world.wake = wake;
        return () => {
          if (world.wake === wake) world.wake = () => {};
        };
      },
    },
    projects: () => [orbit],
    providers: async () => ({ codex: true, claude: world.installed }),
    secrets(key) {
      const store = world.kept.get(key) ?? memorySecrets();
      world.kept.set(key, store);
      return store;
    },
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
    goesOn: () => false,
    source: () => Promise.reject(Error("unused")),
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

test("delivery age includes time spent in a relay while the host was offline", async () => {
  const s = session();
  const { id, url } = await hooked(
    s,
    task({ schedule: { kind: "webhook", perHour: 10, maxDeliveryAgeMinutes: 15 } }),
  );
  const request = () => new Request(url, { method: "POST", body: '{"title":"Build"}' });
  expect((await s.scheduler.webhook(request(), start - 16 * MINUTE)).status).toBe(200);
  expect((await s.webhookDeliveries(id))[0].outcome).toBe("expired");
  expect(await s.runs()).toBeEmpty();
  expect((await s.scheduler.webhook(request(), start - 15 * MINUTE)).status).toBe(202);
});

test("only a new scheduler can reopen a webhook after shutdown", async () => {
  const db = new Database(":memory:");
  const first = session(db);
  const { id, url } = await hooked(first);
  const closing = first.scheduler.close();
  await expect(first.taskWebhook(id, true)).rejects.toThrow("closed");
  await closing;
  await expect(first.taskWebhook(id)).rejects.toThrow("closed");
  await expect(first.removeTask(id)).rejects.toThrow("closed");
  await expect(first.saveTask(task())).rejects.toThrow("closed");
  expect((await first.post(url, {})).status).toBe(404);
  const second = session(db);
  expect((await second.taskWebhook(id)).url).toBe(url);
  await second.scheduler.close();
  db.close();
});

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
  const filters = [{ path: "body.action", op: "in" as const, values: ["opened"] }];
  const settings = task({ schedule: { kind: "webhook", perHour: 10, filters } });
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

test("a rejected task save removes its unclaimed signing secret", async () => {
  const db = new Database(":memory:");
  const s = session(db);
  open.push(db);
  db.exec(
    "CREATE TRIGGER refused BEFORE INSERT ON scheduledTasks BEGIN SELECT RAISE(ABORT, 'save failed'); END;",
  );
  const settings = task({
    schedule: {
      kind: "webhook",
      perHour: 10,
      signature: { header: "X-Signature", encoding: "hex", prefix: "" },
    },
  });
  await expect(s.saveTask(settings, undefined, "unused")).rejects.toThrow("save failed");
  expect(s.world.kept.size).toBe(1);
  for (const secret of s.world.kept.values()) expect(await secret.get()).toBeNull();
  expect((await s.tasks()).tasks).toEqual([]);
});

test("a signed webhook runs only what its secret signed", async () => {
  const s = session();
  const signature = { header: "X-Hub-Signature-256", encoding: "hex" as const, prefix: "sha256=" };
  const schedule: Schedule = { kind: "webhook", perHour: 10, signature };
  const settings = task({ schedule });
  await expect(s.saveTask(settings)).rejects.toThrow("Enter the signing secret.");
  expect((await s.tasks()).tasks).toEqual([]);

  const saved = await s.saveTask(settings, undefined, "It's a Secret to Everybody");
  expect(JSON.stringify(saved)).not.toContain("Everybody");
  const { id } = saved.tasks[0];
  const { url } = await s.taskWebhook(id);
  // GitHub's documented example.
  const github = "sha256=757107ea0eb2509fc211221cce984b8a37570b6d7586c22c46f4379c8b043e17";
  const send = (header: Record<string, string>, body: RequestInit["body"] = "Hello, World!") =>
    s.post(url, "", { body, headers: header }).then((response) => response.status);
  expect(await send({ "x-hub-signature-256": github })).toBe(202);
  const delivery = await s.webhookDelivery((await s.webhookDeliveries(id))[0].id);
  expect(delivery.signatureVerified).toBe(true);
  expect(JSON.stringify(delivery)).not.toContain(github);
  expect(await send({ "x-hub-signature-256": github }, "Hello, World?")).toBe(401);
  expect(await send({ "x-hub-signature-256": github.slice(7) })).toBe(401);
  expect(await send({ "x-hub-signature-256": github.slice(0, -2) })).toBe(401);
  expect(await send({ "x-hub-signature-256": "sha256=" })).toBe(401);
  expect(await send({})).toBe(401);

  // The signature is over the bytes, also where they are no text. Saving again keeps the secret.
  const base64: Schedule = { ...schedule, signature: { ...signature, encoding: "base64", prefix: "" } };
  await s.saveTask({ ...settings, schedule: base64 }, id);
  const bytes = new Uint8Array([0xff, 0x00, 0x80]);
  const sign = (secret: string) => createHmac("sha256", secret).update(bytes).digest("base64");
  const old = sign("It's a Secret to Everybody");
  expect(await send({ "x-hub-signature-256": old }, bytes)).toBe(202);
  await s.saveTask({ ...settings, schedule: base64 }, id, " new secret ");
  expect(await send({ "x-hub-signature-256": old }, bytes)).toBe(401);
  expect(await send({ "x-hub-signature-256": sign("new secret") }, bytes)).toBe(202);

  // The store holds only the secret in use, and none once the task is gone.
  const kept = async () =>
    (await Promise.all([...s.world.kept.values()].map((store) => store.get()))).filter(Boolean);
  expect(await kept()).toEqual(["new secret"]);
  await s.removeTask(id);
  expect(await kept()).toEqual([]);
});

test("a request sent twice starts one run, unless that run never started", async () => {
  const s = session();
  const duplicateKey = "{{headers.x-github-delivery}}";
  const { id, url } = await hooked(
    s,
    task({ schedule: { kind: "webhook", perHour: 60, duplicateKey } }),
  );
  const send = (delivery?: string) =>
    s
      .post(url, { title: "Crash" }, { headers: delivery ? { "x-github-delivery": delivery } : {} })
      .then((response) => response.status);
  expect(await send("one")).toBe(202);
  await s.settled(() => s.world.started.length === 1);
  s.finish(0);
  expect(await send("one")).toBe(200);
  // Without the header there is nothing to compare.
  expect([await send(), await send()]).toEqual([202, 202]);
  for (const n of [1, 2]) {
    await s.settled(() => s.world.started.length === n + 1);
    s.finish(n);
  }
  s.world.installed = false;
  expect(await send("two")).toBe(202);
  for (let seen = -1; (await s.runs())[0].outcome !== "skipped";) seen = await s.scheduler.until(seen);
  s.world.installed = true;
  expect(await send("two")).toBe(202);
  s.world.time += 7 * 24 * 60 * MINUTE;
  expect(await send("one")).toBe(202);
  expect((await s.webhookDeliveries(id)).map((item) => item.outcome)).toEqual([
    ...(["accepted", "accepted", "accepted", "accepted", "accepted"] as const),
    ...(["duplicate", "accepted"] as const),
  ]);
});

test("the log keeps the latest requests without credentials and with the start of long bodies", async () => {
  const s = session();
  const filters = [{ path: "body.action", op: "equals" as const, value: "opened" }];
  const { id, url } = await hooked(
    s,
    task({
      prompt: "Check {{body.title}} {{headers.authorization}} {{query.token}} {{body.missing}}",
      schedule: { kind: "webhook", perHour: 60, filters },
    }),
  );
  const secret = url.split("/").at(-1)!;
  await s.post(
    url + "?token=hunter2&from=ci",
    { action: "opened", title: "Crash" },
    { headers: { authorization: "Bearer hunter2", "x-github-event": "issues" } },
  );
  await s.settled(() => s.world.started.length === 1);
  for (let n = 0; n < 31; n++) await s.post(url, { action: "closed", n });
  s.world.time += MINUTE;
  await s.post(url, { action: "closed", text: "é".repeat(maxLoggedBody) });

  // What was ignored does not push out what ran.
  const list = await s.webhookDeliveries(id);
  expect(list.length).toBe(31);
  expect(list[0]).toMatchObject({
    outcome: "filtered",
    message: "Ignored. Filter 1 (body.action) did not match.",
    received: start + MINUTE,
  });
  expect(list.at(-1)).toMatchObject({ outcome: "accepted", thread: s.world.started[0].id });
  const long = await s.webhookDelivery(list[0].id);
  expect(Buffer.byteLength(long.body)).toBeLessThanOrEqual(maxLoggedBody);
  expect(long.body).toEndWith("é");
  expect(long.bytes).toBeGreaterThan(2 * maxLoggedBody);

  const first = await s.webhookDelivery(list.at(-1)!.id);
  expect(JSON.parse(first.body)).toEqual({ action: "opened", title: "Crash" });
  expect(first.headers).toContainEqual(["x-github-event", "issues"]);
  expect(first.query).toContain("from=ci");
  expect(first.promptPreview).toContain("Crash");
  expect(first.emptyFields).toEqual(["body.missing"]);
  expect(JSON.stringify(first)).not.toContain("hunter2");
  expect(JSON.stringify([first, list])).not.toContain(secret);
  await s.removeTask(id);
  expect(await s.webhookDeliveries(id)).toEqual([]);
});

test("a task saved with the one condition of older versions keeps it", async () => {
  const db = new Database(":memory:");
  const first = session(db);
  const { id, url } = await hooked(first);
  first.scheduler.close();
  const only = { path: "body.action", values: ["opened"] };
  db.run("UPDATE scheduledTasks SET data=json_set(data,'$.schedule.only',json(?)) WHERE id=?", [
    JSON.stringify(only),
    id,
  ]);
  const second = session(db);
  expect((await second.post(url, { action: "closed" })).status).toBe(200);
  expect((await second.post(url, { action: "opened" })).status).toBe(202);
  expect((await second.tasks()).tasks[0].schedule).toMatchObject({ filters: [{ ...only, op: "in" }] });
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

test("coalescing survives restart, holds the first deadline and sends only the latest payload", async () => {
  const db = new Database(":memory:");
  const first = session(db);
  const settings = task({
    schedule: {
      kind: "webhook",
      perHour: 1,
      duplicateKey: "{{body.delivery}}",
      coalesceKey: "{{body.id}}",
      coalesceWindowSeconds: 20,
    },
  });
  const { id, url } = await hooked(first, settings);
  expect((await first.post(url, { delivery: 1, id: 12, title: "old" })).status).toBe(202);
  first.world.time += 15000;
  expect(
    (
      await first.post(
        url,
        { delivery: 2, id: 12, title: "latest" },
        { headers: { authorization: "hidden" } },
      )
    ).status,
  ).toBe(202);
  expect((await first.post(url, { delivery: 2, id: 12, title: "duplicate" })).status).toBe(200);
  expect((await first.webhookDeliveries(id)).map((d) => d.outcome)).toEqual([
    "duplicate",
    "coalesced",
    "pending",
  ]);
  expect(first.world.started).toBeEmpty();
  expect(JSON.stringify(db.query("SELECT * FROM webhookWindows").all())).not.toContain("hidden");
  await first.scheduler.close();
  const second = session(db);
  second.world.time = start + 20000;
  second.world.wake();
  await second.settled(() => second.world.started.length === 1);
  expect(second.world.started[0].prompt).toContain(">latest<");
  const [, latest, old] = await second.webhookDeliveries(id);
  expect(await second.webhookDelivery(latest.id)).toMatchObject({
    promptSent: true,
    promptPreview: second.world.started[0].prompt,
  });
  expect((await second.webhookDelivery(old.id)).promptSent).toBeUndefined();
  expect((await second.webhookDeliveries(id)).at(-1)?.outcome).toBe("accepted");
  expect(db.query("SELECT * FROM webhookWindows").all()).toBeEmpty();
  second.finish(0);
});

test("a missing coalesce key starts immediately, disabling a task cancels its pending windows", async () => {
  const s = session();
  const settings = task({ schedule: { kind: "webhook", perHour: 3, coalesceKey: "{{body.id}}" } });
  const { id, url } = await hooked(s, settings);
  await s.post(url, { title: "no key" });
  await s.settled(() => s.world.started.length === 1);
  s.finish(0);
  await s.post(url, { id: 5, title: "held" });
  await s.saveTask({ ...settings, enabled: false }, id);
  expect((await s.runs())[0].outcome).toBe("skipped");
  await s.saveTask(settings, id);
  s.world.time += 3 * MINUTE;
  s.world.wake();
  expect(s.world.started).toHaveLength(1);
});
