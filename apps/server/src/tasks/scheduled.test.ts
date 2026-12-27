import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { fixture } from "@w-code/testing/fixture";
import type { RunInput } from "@w-code/agents";
import type { Info, Methods, UsageRecord } from "@w-code/contracts";
import type { TaskList, TaskSettings } from "@w-code/tasks";
import { startHost } from "..";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const MINUTE = 60000;
const start = Date.parse("2026-07-01T08:00:00Z");
type Host = ReturnType<typeof startHost>;
type Events = ReturnType<Methods["taskEvents"]>;

let project: Awaited<ReturnType<typeof fixture>>;
let hosts: Host[] = [];
let time = start;
let wake: (() => void) | undefined;
let runs: RunInput[] = [];
/** A turn waits here until the test lets the fake agent answer. */
let answer = () => {};
beforeEach(async () => {
  project = await fixture();
  time = start;
  runs = [];
});
afterEach(async () => {
  answer();
  for (const host of hosts) await host.close();
  hosts = [];
  await rm(project.profile, { recursive: true, force: true });
});
function open() {
  const held = new Promise<void>((resolve) => (answer = resolve));
  let began = () => {};
  /** Resolves once the fake agent was asked to run. */
  const ran = new Promise<void>((resolve) => (began = resolve));
  const host = startHost({
    ...project,
    assets,
    clock: {
      now: () => time,
      zone: () => "UTC",
      after(_, run) {
        wake = run;
        return () => (wake = undefined);
      },
    },
    async run(input, emit) {
      runs.push(input);
      began();
      emit({ type: "session", value: "session-1" });
      await Promise.race([
        held,
        new Promise((resolve) => input.signal.addEventListener("abort", resolve, { once: true })),
      ]);
      input.signal.throwIfAborted();
      emit({ type: "usage", value: { input: 10, output: 5 } });
      emit({ type: "text", value: "Reviewed." });
    },
  });
  hosts.push(host);
  const post = (name: string, body: unknown) =>
    fetch(host.origin + "/api/" + name, {
      method: "POST",
      headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
      body: JSON.stringify(body),
    });
  async function call<T>(name: string, ...args: unknown[]): Promise<T> {
    const response = await post(name, args);
    if (!response.ok) throw Error(await response.text());
    return response.json();
  }
  return { host, call, post, ran };
}
test("Labs exposes only server settings and uses the same validated preferences as the host", async () => {
  const { call, post } = open();
  type Snapshot = ReturnType<Methods["labsSettings"]>;
  const read = () => call<Snapshot>("labsSettings");
  const original = await read();
  expect(original.settings).toMatchObject({ workflowsEnabled: false, workflowSkippedRunsKept: 500 });
  expect(original.settings).not.toHaveProperty("broadcastMode");
  for (const n of [0, 10000]) {
    const changed = await call<Snapshot>("labsSettings", null, { workflowsEnabled: true, workflowSkippedRunsKept: n });
    expect(changed.settings.workflowSkippedRunsKept).toBe(n);
    expect((await read()).settings.workflowsEnabled).toBe(true);
  }
  expect((await post("labsSettings", [null, { broadcastMode: true }])).ok).toBe(false);
  expect((await post("labsSettings", [null, { workflowSkippedRunsKept: 10001 }])).ok).toBe(false);
  await call("labsSettings", null, { workflowSkippedRunsKept: null });
  expect((await read()).settings.workflowSkippedRunsKept).toBe(500);
});

function advance(to: number) {
  time = to;
  const fire = wake;
  wake = undefined;
  fire?.();
}
const task = (root: string): TaskSettings => ({
  name: "Morning review",
  prompt: "Review the open pull requests.",
  project: root,
  provider: "claude",
  model: "claude-test-1",
  access: "auto-accept-edits",
  schedule: { kind: "interval", minutes: 30 },
  enabled: true,
});

test("a scheduled run reaches the workbench once, as a thread with a normal turn", async () => {
  const { call, post, ran } = open();
  const info = await call<Info>("init");
  const [{ id: root }] = info.projects;
  await call("saveTask", task(root));
  const { version } = await call<Events>("taskEvents", -1);
  expect(runs).toEqual([]);

  const next = call<Events>("taskEvents", version);
  advance(start + 30 * MINUTE);
  const events = await next;
  await ran;
  expect(runs).toMatchObject([
    { cwd: root, prompt: "Review the open pull requests.", access: "auto-accept-edits" },
  ]);
  expect(runs[0]).toMatchObject({ provider: "claude", model: "claude-test-1" });
  // Only the scheduled thread is handed over, with its turn to follow.
  expect(events.threads).toMatchObject([
    {
      project: root,
      title: "Morning review",
      scheduled: "Morning review",
      provider: "claude",
      model: "claude-test-1",
      access: "auto-accept-edits",
      messages: [{ role: "user", text: "Review the open pull requests." }, { role: "assistant" }],
    },
  ]);
  const [thread] = events.threads;
  expect(events.activeTurns).toMatchObject([
    { thread: thread.id, workspace: root, userText: "Review the open pull requests." },
  ]);
  // The turn can be followed like one the workbench started.
  const turnId = events.activeTurns[0].id;
  const stream = await post("follow", { workspace: root, id: thread.id, turnId });
  answer();
  const lines = (await stream.text())
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line));
  expect(lines.map((event) => event.type)).toContain("text");
  expect(lines.at(-1)).toMatchObject({ type: "end" });

  // It is a normal turn in the usage ledger.
  expect(await call<UsageRecord[]>("usage")).toMatchObject([
    { thread: thread.id, turn: events.activeTurns[0].id, provider: "claude", input: 10, output: 5 },
  ]);
  const done = await call<Events>("taskEvents", events.version);
  expect((await call<TaskList>("tasks")).tasks[0].runs).toMatchObject([
    { outcome: "completed", thread: thread.id, slot: start + 30 * MINUTE },
  ]);

  // Until the workbench saves it, every start hands it over again, complete and only once.
  expect(done.threads).toMatchObject([{ id: thread.id, messages: [{}, { text: "Reviewed." }] }]);
  const again = await call<Info>("init");
  const mine = again.state.threads.filter((item) => item.id === thread.id);
  expect(mine).toMatchObject([{ scheduled: "Morning review", messages: [{}, { text: "Reviewed." }] }]);
  await call("persist", again.state, [root]);
  expect((await call<Events>("taskEvents", -1)).threads).toEqual([]);
  const saved = await call<Info>("init");
  expect(saved.state.threads.filter((item) => item.id === thread.id)).toEqual(mine);
  expect(saved.state.threads.length).toBe(again.state.threads.length);
});

test("a restart in the same slot hands the thread over and does not run the slot again", async () => {
  const first = open();
  const [{ id: root }] = (await first.call<Info>("init")).projects;
  await first.call("saveTask", task(root));
  const { version } = await first.call<Events>("taskEvents", -1);
  const next = first.call<Events>("taskEvents", version);
  advance(start + 30 * MINUTE);
  const [thread] = (await next).threads;
  await first.ran;
  await first.host.close();
  hosts = [];

  time = start + 30 * MINUTE + 5000;
  const second = open();
  advance(time);
  const info = await second.call<Info>("init");
  expect(runs.length).toBe(1);
  expect(info.state.threads.filter((item) => item.scheduled)).toMatchObject([
    {
      id: thread.id,
      title: "Morning review",
      messages: [
        { role: "user", text: "Review the open pull requests." },
        { role: "assistant" },
        {
          role: "error",
          text: "Interrupted when the workspace closed. Send another message to continue.",
        },
      ],
    },
  ]);
  expect(info.activeTurns).toEqual([]);
  const listed = await second.call<TaskList>("tasks");
  expect(listed.tasks[0].runs).toMatchObject([{ outcome: "interrupted", thread: thread.id }]);
  expect(listed.tasks[0].next).toBe(start + 60 * MINUTE);

  // A deleted thread is not handed over again.
  await second.call("forgetThread", root, thread.id);
  expect((await second.call<Info>("init")).state.threads.filter((item) => item.scheduled)).toEqual([]);
});

test("old profiles open unchanged and a custom frontend schedules nothing", async () => {
  const { call } = open();
  const info = await call<Info>("init");
  expect(info.state.threads.length).toBe(5);
  expect(info.state.threads.some((thread) => thread.scheduled !== undefined)).toBeFalse();
  expect(await call<TaskList>("tasks")).toEqual({ paused: false, zone: "UTC", tasks: [] });
  // Nothing is armed without a task.
  expect(wake).toBeUndefined();
  const custom = startHost({ ...project, assets, frontend: assets });
  hosts.push(custom);
  const refused = await fetch(custom.origin + "/api/tasks", {
    method: "POST",
    headers: { origin: custom.origin, authorization: "Bearer " + new URL(custom.url).hash.slice(1) },
    body: "[]",
  });
  expect(await refused.text()).toBe("Scheduled tasks need the built-in workbench.");
});
