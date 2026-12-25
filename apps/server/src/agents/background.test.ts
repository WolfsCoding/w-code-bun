import { afterEach, beforeEach, expect, test } from "bun:test";
import { realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { runAgentWith } from "@w-code/agents";
import type { AgentEvents, Info, WireEvent } from "@w-code/contracts";
import { wouldEndCommands, type LeftCommands } from "@w-code/contracts/background";
import { startHost } from "..";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
const fake = resolve(import.meta.dir, "../../../../packages/agents/src/fixtures/fake-background.ts");

let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let host: ReturnType<typeof startHost>;
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  host = startHost({
    root,
    database: project.database,
    assets,
    run: (input, emit) => runAgentWith(input, emit, [process.execPath, fake]),
  });
  await api("init");
});
afterEach(async () => {
  await host.close();
  // Git can still be at a turn's last snapshot.
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

const post = (name: string, args: unknown) =>
  fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
async function api<T>(name: string, ...args: unknown[]): Promise<T> {
  const response = await post(name, args);
  if (!response.ok) throw Error(await response.text());
  return response.json() as Promise<T>;
}
async function read(response: Response | Promise<Response>) {
  const stream = await response;
  const text = await stream.text();
  if (!stream.ok) throw Error(text);
  const events = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as WireEvent);
  return {
    events,
    text: events.flatMap((event) => (event.type === "text" ? event.value.trim() : [])).join("\n"),
  };
}
const file = (id: string) => join(project.profile, id);
const end = (id: string) => Bun.write(file(id), "");
const job = (id: string, prompt: string, more: object = {}) => ({
  ...{ workspace: root, id, provider: "claude", access: "full-access", userText: prompt },
  prompt: prompt.replace(/\{(\w+)\}/g, (_, name) =>
    JSON.stringify({ id: name, until: file(name), description: "Run " + name }),
  ),
  ...more,
});
const run = (...args: Parameters<typeof job>) => read(post("run", job(...args)));
/** Waits for what the page would be told. */
async function until(done: (events: AgentEvents) => boolean) {
  for (let seen = -1; ;) {
    const events = await api<AgentEvents>("agentEvents", seen);
    if (done(events)) return events;
    seen = events.version;
  }
}
const left = ({ commands }: AgentEvents, thread: string): LeftCommands["commands"] =>
  commands.find((item) => item.thread === thread)?.commands ?? [];
const pid = async (thread: string, id: string) =>
  Number(/pid (\d+)/.exec(await api("leftOutput", thread, id))![1]);
function alive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

test("a command outlives its turn, and its end starts a turn in the thread", async () => {
  expect((await run("t1", "RUN {build}\nStarted it")).text).toBe("Answer to Started it");
  const [command] = left(await api("agentEvents", -1), "t1");
  expect(command).toMatchObject({ id: "build", command: "bun run build", description: "Run build" });
  expect(host.running).toBe(1);
  const process = await pid("t1", "build");

  // The next message goes to the same process, which still reaches the tools of the app.
  const next = await run("t1", 'What now?\nCALL list_projects {}\nCALL background_wait {"ids":["x"]}');
  expect(next.text).toContain("Answer to What now?");
  expect(next.text).toContain(JSON.stringify(root).slice(1, -1));
  expect(next.text).toContain("unmatched");
  expect(alive(process)).toBeTrue();

  await end("build");
  const events = await until(({ turns }) => turns.length > 0);
  const [turn] = events.turns;
  const summary = 'Background command "Run build" completed (exit code 0)';
  expect(turn).toMatchObject({ thread: "t1", userText: summary, from: "a background command" });
  const woken = await read(post("follow", { workspace: root, id: "t1", turnId: turn.id }));
  expect(woken.text).toBe("Read: " + summary);
  expect(woken.events.at(-1)!.type).toBe("end");
  await until((events) => !left(events, "t1").length);
  expect(host.running).toBe(0);
  expect(alive(process)).toBeFalse();
}, 15000);

test("a turn stays open for the commands the agent waits for", async () => {
  const over = run(
    "t1",
    'RUN {login}\nRUN {serve}\nCALL background_wait {"ids":["login"],"needs_user":true}',
  );
  const events = await until((events) => left(events, "t1").some((command) => command.waiting));
  expect(left(events, "t1")).toMatchObject([{ id: "login", needsUser: true }, { id: "serve" }]);
  expect(left(events, "t1")[1].waiting).toBeUndefined();
  await end("login");
  const { text, events: said } = await over;
  expect(text).toContain('Read: Background command "Run login" completed (exit code 0)');
  expect(said.filter((event) => event.type === "status").map((event) => event.value)).toContain(
    "waiting",
  );
  expect((await api<AgentEvents>("agentEvents", -1)).turns).toEqual([]);
}, 15000);

test("a turn that would end commands is refused, until they are stopped", async () => {
  await run("t1", "RUN {serve}", { model: "one" });
  const process = await pid("t1", "serve");
  await expect(run("t1", "Hello", { model: "two" })).rejects.toThrow(wouldEndCommands);
  await expect(run("t1", "Hello", { model: "one", fresh: true })).rejects.toThrow(wouldEndCommands);
  expect(alive(process)).toBeTrue();
  expect(await api("turns", root, "t1")).toHaveLength(1);
  expect(await api<boolean>("stopCommand", "t1", "serve")).toBeTrue();
  await until((events) => !left(events, "t1").length);
  expect(alive(process)).toBeFalse();
  expect((await run("t1", "Hello", { model: "two" })).text).toBe("Answer to Hello");
  expect(await api<boolean>("stopCommand", "t1", "serve")).toBeFalse();
}, 15000);

test("stopping, archiving and deleting a thread and closing the host leave no process", async () => {
  const ids = ["stopped", "midway", "archived", "deleted", "closed"];
  await Promise.all(ids.map((id) => run(id, `RUN {${id}}`)));
  const pids = Object.fromEntries(
    await Promise.all(ids.map(async (id) => [id, await pid(id, id)] as const)),
  );
  const living = () => ids.filter((id) => alive(pids[id]));
  expect(living()).toEqual(ids);

  expect(await api<boolean>("cancel", "stopped")).toBeTrue();
  expect(living()).toEqual(ids.slice(1));

  const over = run("midway", "BLOCK {other}");
  await until((events) => left(events, "midway").length > 0);
  while (!(await api<boolean>("steer", "midway", { text: "x", prompt: "x" })));
  expect(await api<boolean>("cancel", "midway")).toBeTrue();
  expect((await over).events.at(-1)).toMatchObject({ type: "error", stoppedByUser: true });
  expect(living()).toEqual(ids.slice(2));

  const { state } = await api<Info>("init");
  const threads = state.threads.map((thread) =>
    thread.id === "archived" ? { ...thread, archivedAt: Date.now() } : thread,
  );
  await api("persist", { ...state, threads }, [root]);
  expect(living()).toEqual(ids.slice(3));

  await api("forgetThread", root, "deleted");
  expect(living()).toEqual(["closed"]);

  await host.close();
  expect(living()).toEqual([]);
}, 20000);
