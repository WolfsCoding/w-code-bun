import { afterEach, beforeEach, expect, test } from "bun:test";
import { realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import type { AgentEvent, AgentRequest, RunInput } from "@w-code/agents";
import type { AgentEvents, Info, Thread } from "@w-code/contracts";
import { startHost } from "..";

const assets = resolve(import.meta.dir, "../../../../examples/frontend");
type Run = { input: RunInput; emit: (event: AgentEvent) => void; end: (answer?: string) => void };

let project: Awaited<ReturnType<typeof worktreeFixture>>;
let root: string;
let host: ReturnType<typeof startHost>;
let runs: Run[];
let all: Run[];
let streams: Promise<unknown>[];
let leaving: boolean;
let waiting: ((run: Run) => void)[];
/** The next run an agent or the user started, once its CLI would have. */
const nextRun = () =>
  new Promise<Run>((resolve) => {
    const run = runs.shift();
    if (run) resolve(run);
    else waiting.push(resolve);
  });
beforeEach(async () => {
  project = await worktreeFixture();
  root = await realpath(project.root);
  runs = [];
  all = [];
  streams = [];
  leaving = false;
  waiting = [];
  host = startHost({
    root,
    database: project.database,
    browser: join(project.profile, "browser"),
    assets,
    run: (input, emit) =>
      new Promise((resolve, reject) => {
        input.signal.addEventListener("abort", () => reject(Error("Stopped")), { once: true });
        const run: Run = {
          input,
          emit,
          end(answer) {
            if (answer !== undefined) emit({ type: "text", value: answer });
            resolve();
          },
        };
        all.push(run);
        const next = waiting.shift();
        if (leaving) run.end();
        else if (next) next(run);
        else runs.push(run);
      }),
  });
});
afterEach(async () => {
  // A turn takes a last snapshot with Git, so the folder is free only after every turn's end.
  leaving = true;
  for (const run of all) run.end();
  await Promise.all(streams);
  for (const { workspace, thread, id } of (await events(-1)).turns)
    await (await post("follow", { workspace, id: thread, turnId: id })).text();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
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
/** Starts a turn as the workbench does. `over` answers with the stream once it ended. */
async function begin(id: string, access = "full-access", job: object = {}) {
  // The response starts with the turn's first event, so it cannot be waited for here.
  const response = post("run", {
    workspace: root,
    id,
    provider: "claude",
    access,
    prompt: "hi",
    ...job,
  });
  const over = response.then((stream) => stream.text());
  streams.push(over);
  return { ...(await nextRun()), over };
}
function rpc(run: Pick<Run, "input">, message: object, headers: Record<string, string> = {}) {
  const { transport } = run.input.mcp!.servers[0];
  if (transport.type !== "http") throw Error("Expected HTTP");
  return fetch(transport.url, {
    method: "POST",
    headers: { ...Object.fromEntries(transport.headers.map((h) => [h.name, h.value])), ...headers },
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, ...message }),
  });
}
async function tool(run: Pick<Run, "input">, name: string, args: object = {}) {
  const response = await rpc(run, { method: "tools/call", params: { name, arguments: args } });
  const data = (await response.text()).split("\n").find((line) => line.startsWith("data: "))!;
  const { content, isError = false } = JSON.parse(data.slice(6)).result;
  return { text: content[0].text as string, isError };
}
async function answer(run: Pick<Run, "input">, name: string, args: object = {}) {
  const { text, isError } = await tool(run, name, args);
  if (isError) throw Error(text);
  return JSON.parse(text);
}
const events = (seen = 0) => api<AgentEvents>("agentEvents", seen);
async function names(run: Pick<Run, "input">): Promise<string[]> {
  const { result } = await (await rpc(run, { method: "tools/list" })).json();
  return result.tools.map((item: { name: string }) => item.name);
}

test("a run's token opens the server for that run only, and never for a page", async () => {
  const run = await begin("t1");
  const { result } = await (await rpc(run, { method: "initialize", params: {} })).json();
  expect(result.serverInfo.name).toBe("w-code");
  expect(await names(run)).toContain("list_threads");
  expect((await rpc(run, { method: "ping" }, { Authorization: "Bearer wrong" })).status).toBe(401);
  expect((await rpc(run, { method: "ping" }, { Origin: host.origin })).status).toBe(403);
  // The token of the page opens nothing here.
  const page = "Bearer " + new URL(host.url).hash.slice(1);
  expect((await rpc(run, { method: "ping" }, { Authorization: page })).status).toBe(401);
  run.end("done");
  await run.over;
  expect((await rpc(run, { method: "ping" })).status).toBe(401);
});

test("a started thread runs in the caller's checkout and is handed over until it is saved", async () => {
  const caller = await begin("t1", "auto", { model: "claude-x", effort: "high" });
  const { thread } = await answer(caller, "start_thread", { prompt: "Write the notes\nin full" });
  const started = await nextRun();
  expect(started.input).toMatchObject({ cwd: root, access: "auto", model: "claude-x", effort: "high" });
  const seen = await events();
  expect(seen.threads).toMatchObject([
    { id: thread, title: "Write the notes", agent: "thread", project: root },
  ]);
  expect(seen.activeTurns).toHaveLength(1);
  started.emit({
    type: "tool",
    value: { id: "s", name: "Command", detail: "bun test", output: "3 pass", status: "completed" },
  });
  started.end("Notes written.");
  const read = await answer(caller, "read_thread", { thread });
  expect(read.messages[0]).toMatchObject({ role: "user", text: "Write the notes\nin full" });
  expect(read.messages[1]).not.toHaveProperty("work");
  const { messages } = await answer(caller, "read_thread", { thread, work: true });
  expect(messages[1].work).toBe("command (completed): bun test\n3 pass");

  // A host that stops before the page saved it still has the thread.
  caller.end();
  await caller.over;
  const { state } = await api<Info>("init");
  expect(state.threads.filter((item) => item.id === thread)).toHaveLength(1);
  const saved: Thread = { ...state.threads.find((item) => item.id === thread)!, title: "Notes" };
  await api("persist", { ...state, threads: [saved] }, [root]);
  const again = (await api<Info>("init")).state.threads.filter((item) => item.id === thread);
  expect(again.map((item) => item.title)).toEqual(["Notes"]);
});

test("a started thread never gets more than the calling thread may", async () => {
  const caller = await begin("t1", "auto");
  const refused = await tool(caller, "start_thread", { prompt: "x", access: "full-access" });
  expect(refused.isError).toBeTrue();
  expect(refused.text).toContain("cannot use a thread that runs in full-access");
  await answer(caller, "start_thread", { prompt: "x", access: "approval-required" });
  expect((await nextRun()).input.access).toBe("approval-required");
});

test("the user is asked in the thread's own card where its mode asks", async () => {
  const response = post("run", {
    ...{ workspace: root, id: "t1", provider: "claude", access: "approval-required", prompt: "hi" },
  });
  const run = await nextRun();
  const reader = response.then((stream) =>
    stream.body!.pipeThrough(new TextDecoderStream()).getReader(),
  );
  async function asked(): Promise<AgentRequest> {
    for (let text = ""; ;) {
      text += (await (await reader).read()).value ?? "";
      for (const line of text.split("\n").slice(0, -1)) {
        const event = JSON.parse(line);
        if (event.type === "approval") return event.value;
      }
    }
  }
  const call = tool(run, "start_thread", { prompt: "Write the notes" });
  const request = await asked();
  expect(request.name).toBe("W Code tool start_thread");
  expect(request.detail).toContain("Write the notes");
  await api("respond", "t1", request.id, { allow: false });
  expect(await call).toEqual({ text: "The user declined this.", isError: true });
  // Reading asks nothing, and a call that cannot work is refused without a card.
  expect((await tool(run, "list_projects")).isError).toBeFalse();
  expect((await tool(run, "send_message", { thread: "t1", message: "x" })).text).toContain("own");
  expect((await tool(run, "start_thread", {})).text).toBe("Give prompt.");
  run.end();
  while (!(await (await reader).read()).done);
});

test("an agent that asks for secrets gets a file for each and no value", async () => {
  const response = post("run", {
    ...{ workspace: root, id: "t1", provider: "claude", access: "full-access", prompt: "hi" },
  });
  const caller = await nextRun();
  const reader = response.then((stream) =>
    stream.body!.pipeThrough(new TextDecoderStream()).getReader(),
  );
  const secret = "correct horse battery";
  let said = "";
  /** The nth request for input. */
  async function asked(count: number): Promise<AgentRequest> {
    for (;;) {
      const inputs = said.split("\n").filter((line) => line.startsWith('{"type":"input"'));
      if (inputs.length >= count && said.endsWith("\n")) return JSON.parse(inputs[count - 1]).value;
      said += (await (await reader).read()).value ?? "";
    }
  }
  const names = ["NPM_TOKEN", "One-time code"];
  const call = tool(caller, "request_secret", {
    ...{ names, reason: "To publish", url: "https://npmjs.com/tokens" },
  });
  const request = await asked(1);
  expect(request).toMatchObject({
    detail: "To publish",
    secret: { names, url: "https://npmjs.com/tokens" },
  });
  const values = { NPM_TOKEN: secret, "One-time code": "123456" };
  expect(await api<boolean>("respondSecret", "t1", "other", values)).toBeFalse();
  expect(await api<boolean>("respondSecret", "t1", request.id, values)).toBeTrue();
  const { text } = await call;
  expect(text).not.toContain(secret);
  const { files } = JSON.parse(text);
  expect(await Bun.file(files.NPM_TOKEN).text()).toBe(secret);
  expect(await Bun.file(files["One-time code"]).text()).toBe("123456");
  // The CLI's adapter keeps the value out of what the agent says from now on.
  expect(caller.input.mcp!.secrets!()).toContain(secret);

  const refused = tool(caller, "request_secret", { names: ["PIN"], reason: "x" });
  await api("respond", "t1", (await asked(2)).id, { allow: false });
  expect(await refused).toMatchObject({
    isError: true,
    text: expect.stringContaining("The user declined"),
  });
  for (const args of [
    { names: [] },
    { names: ["A", "A"] },
    { names: ["A\nB"] },
    { names: ["A"], url: "file:///etc/passwd" },
  ])
    expect((await tool(caller, "request_secret", { reason: "x", ...args })).isError).toBeTrue();
  caller.end();
  for (;;) {
    const { done, value = "" } = await (await reader).read();
    said += value;
    if (done) break;
  }
  expect(said).not.toContain(secret);
});

test("a message starts a turn in an idle thread and goes into a running one", async () => {
  const { state } = await api<Info>("init");
  const target = await begin("target", "auto", { userText: "First" });
  target.end("One.");
  await target.over;
  const threads = (await api<Info>("init")).state.threads.map((thread) =>
    thread.id === "target" ? { ...thread, access: "auto" as const, title: "Target" } : thread,
  );
  await api("persist", { ...state, threads }, [root]);

  const caller = await begin("t1", "auto");
  const sent = await answer(caller, "send_message", { thread: "target", message: "And now?" });
  expect(sent.sent).toBe("as a new turn");
  const turn = await nextRun();
  expect(turn.input.prompt).toContain("Current request:\nAnd now?");
  expect((await events()).turns).toMatchObject([{ thread: "target", userText: "And now?" }]);
  expect((await tool(caller, "send_message", { thread: "target", message: "x" })).text).toContain(
    "takes no message now",
  );
  const steered: string[] = [];
  turn.input.steering?.((prompt) => steered.push(prompt) > 0);
  expect(await answer(caller, "send_message", { thread: "target", message: "Faster" })).toMatchObject({
    sent: "into its running turn",
  });
  expect(steered).toEqual(["Faster"]);
  turn.end();

  const weak = await begin("t2", "auto-accept-edits");
  const refused = await tool(weak, "send_message", { thread: "target", message: "x" });
  expect(refused.text).toContain("cannot use a thread that runs in auto");
});

test("a delegated task hands its result back, waited for or not", async () => {
  const parent = await begin("t1", "full-access", { userText: "Plan" });
  const { task } = await answer(parent, "delegate_task", { task: "Count the files" });
  const child = await nextRun();
  expect(await names(child)).not.toContain("delegate_task");
  expect((await events()).threads).toMatchObject([{ id: task, agent: "delegate", parent: "t1" }]);
  const wait = answer(parent, "wait_for_tasks");
  child.end("There are 12.");
  expect(await wait).toMatchObject({ tasks: [{ task, state: "completed", result: "There are 12." }] });

  // Not waited for, the result comes as a message once the parent is idle.
  await answer(parent, "delegate_task", { task: "Count the folders" });
  const late = await nextRun();
  const { state } = await api<Info>("init");
  await api("persist", state, [root]);
  parent.end("Later.");
  await parent.over;
  late.end("There are 3.");
  const report = await nextRun();
  expect(report.input.prompt).toContain("There are 3.");
  expect(report.input.prompt).not.toContain("There are 12.");
  report.end();
});

test("a stopped parent takes its tasks along, and one task can be cancelled", async () => {
  const parent = await begin("t1");
  const first = await answer(parent, "delegate_task", { task: "One" });
  const one = await nextRun();
  expect(await answer(parent, "cancel_task", { task: first.task })).toMatchObject({ state: "stopped" });
  expect(one.input.signal.aborted).toBeTrue();
  await answer(parent, "delegate_task", { task: "Two" });
  const two = await nextRun();
  const stopped = new Promise((resolve) => two.input.signal.addEventListener("abort", resolve));
  await api("cancel", "t1");
  await stopped;
});

test("browser tools honor the project override and refuse direct calls when disabled", async () => {
  const { projects } = await api<Info>("init");
  const id = projects.find((project) => project.root === root)!.id;
  await api("preferences", "device", { agentBrowser: false });
  const run = await begin("t1");
  expect(await names(run)).not.toContain("browser_open");
  expect((await tool(run, "browser_tabs")).isError).toBeTrue();
  await api("preferences", "project", { agentBrowser: true }, id);
  expect(await names(run)).toContain("browser_open");
  expect((await tool(run, "browser_tabs")).isError).toBeFalse();
  await api("preferences", "project", { agentBrowser: null }, id);
  expect(await names(run)).not.toContain("browser_open");
});

test("a run shows pages in its reply and uses its thread's browser", async () => {
  const run = await begin("t1", "approval-required");
  const page = "<!doctype html><p>Hi</p>";
  const { frame } = await answer(run, "html_render", { html: page, title: "Hi" });
  expect(await (await fetch(`${host.origin}/frame/${frame.id}`)).text()).toContain("<p>Hi</p>");
  expect((await tool(run, "browser_tabs")).text).toBe("No tabs are open.");
  expect(await tool(run, "browser_scroll", { pixels: "far" })).toEqual({
    text: "pixels must be a number.",
    isError: true,
  });
});

test("a worktree thread works on a new branch apart from the caller's files", async () => {
  const caller = await begin("t1");
  await answer(caller, "start_thread", { prompt: "Try it", worktree: true });
  const { input } = await nextRun();
  expect(input.cwd).not.toBe(root);
  const branch = Bun.spawnSync(["git", "branch", "--show-current"], { cwd: input.cwd });
  expect(branch.stdout.toString()).toStartWith("agent/");
});

test("agents add and rename projects, and the page hears of it", async () => {
  const caller = await begin("t1");
  const { projects } = await answer(caller, "list_projects");
  expect(projects).toMatchObject([{ id: root }]);
  await answer(caller, "update_project", { project: root, name: "Orbit" });
  const added = await answer(caller, "add_project", { folder: project.profile });
  const seen = await events();
  expect(seen.projects?.map((item) => item.name)).toContain("Orbit");
  expect(seen.projects?.map((item) => item.id)).toContain(added.id);
});
