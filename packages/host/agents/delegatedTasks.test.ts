import { afterEach, beforeEach, expect, test } from "bun:test";
import { rm } from "node:fs/promises";
import { resolve } from "node:path";
import { scriptedAgent } from "../../../scripts/fixtures/agentFixture";
import { fixture } from "../../../scripts/fixtures/fixture";
import type { AgentEvent, RunInput } from "../../agents";
import type { AccountEntry } from "../../agents/accounts";
import type { AgentEvents, Info } from "../../protocol";
import { CONTINUE_PROMPT } from "../../protocol/transcript";
import { startHost } from "../index";

const assets = resolve(import.meta.dir, "../../../examples/frontend");

let project: Awaited<ReturnType<typeof fixture>>;
let agent: ReturnType<typeof scriptedAgent>;
let host: ReturnType<typeof startHost>;
let root: string;
/** What an agent does when it is told to go on. */
let goOn: string;
let arrivals: RunInput[];
let watchers: (() => void)[];

function start() {
  host = startHost({
    root: project.root,
    database: project.database,
    assets,
    run: (input: RunInput, emit: (event: AgentEvent) => void) => {
      arrivals.push(input);
      for (const look of watchers.splice(0)) look();
      return agent.run(input.prompt === CONTINUE_PROMPT ? { ...input, prompt: goOn } : input, emit);
    },
  });
}
/** The first run from the `after`th on whose prompt holds `text`, also when it started before. */
async function runWith(text: string, after = 0) {
  for (;;) {
    const found = arrivals.slice(after).find((input) => input.prompt.includes(text));
    if (found) return found;
    await new Promise<void>((resolve) => watchers.push(resolve));
  }
}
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
/** Runs a turn as the workbench does, to its end. */
const send = async (id: string, prompt: string, job: object = {}) =>
  (
    await post("run", {
      ...{ workspace: root, project: root, id, provider: "claude", access: "full-access" },
      ...{ prompt, userText: prompt, ...job },
    })
  ).text();
const threadsNow = async () => (await api<Info>("init")).state.threads;
const delegate = (task: string) => "CALL delegate_task " + JSON.stringify({ task });

beforeEach(async () => {
  project = await fixture();
  agent = scriptedAgent();
  arrivals = [];
  watchers = [];
  goOn = "SAY Went on.";
  start();
  root = (await api<Info>("init")).projects[0].id;
});
afterEach(async () => {
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
});

test("a task the app cut off goes on after a restart, and its result reaches the parent", async () => {
  await send("parent", delegate("HOLD forever") + "\nSAY I handed it on.");
  await runWith("HOLD forever", 1);
  await host.close();
  goOn = "HOLD late\nSAY There are 12.";
  arrivals = [];
  start();
  // No page has asked for anything yet.
  const child = await runWith(CONTINUE_PROMPT);
  const { transport } = child.mcp!.servers[0];
  if (transport.type !== "http") throw Error("Expected HTTP");
  const response = await fetch(transport.url, {
    method: "POST",
    headers: transport.headers.map(({ name, value }) => [name, value] as [string, string]),
    body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/list" }),
  });
  // It is still a task, so it hands out none of its own.
  expect(await response.text()).not.toContain("delegate_task");
  agent.release("late");
  const report = await runWith("The delegated task is done.");
  expect(report.prompt).toContain("There are 12.");
});

/** The turn of the task that `parent` handed out, which `seen` reads until an event of `type`. */
async function taskTurn(parent: string, type: string) {
  const { turns, threads } = await api<AgentEvents>("agentEvents", 0);
  const child = threads.find((thread) => thread.parent === parent)!;
  const turn = turns.find((item) => item.thread === child.id)!;
  const stream = await post("follow", { workspace: root, id: child.id, turnId: turn.id });
  let text = "";
  for await (const chunk of stream.body!.pipeThrough(new TextDecoderStream())) {
    text += chunk;
    if (text.includes(`{"type":"${type}"`)) return child.id;
  }
  throw Error("No " + type + " in " + text);
}

test("a result nobody has read is still there after a restart", async () => {
  const parent = send("parent", delegate("SAY There are 12.") + "\nHOLD forever");
  await runWith("SAY There are 12.", 1);
  // The parent still works, so the result waits for it.
  await taskTurn("parent", "end");
  await host.close();
  await parent;
  start();
  await send("parent", "CALL wait_for_tasks");
  expect(JSON.parse(agent.answers.at(-1)!.text).tasks).toMatchObject([
    { state: "completed", result: "There are 12.\n" },
  ]);
});

test("nothing starts by itself when the user turned that off, and going on still counts", async () => {
  await api("preferences", "device", { continueAfterRestart: false });
  await send("parent", delegate("HOLD forever"));
  await runWith("HOLD forever", 1);
  await host.close();
  arrivals = [];
  start();
  const child = (await threadsNow()).find((thread) => thread.parent === "parent")!;
  expect(arrivals).toEqual([]);
  await send(child.id, "SAY There are 12.", { sessionId: child.sessionId });
  const report = await runWith("The delegated task is done.");
  expect(report.prompt).toContain("There are 12.");
});

test("a task that waited for the user is reported as ended", async () => {
  const task = 'CALL update_project {"project":' + JSON.stringify(root) + ',"name":"Comet"}';
  await send("parent", "CALL delegate_task " + JSON.stringify({ task, access: "approval-required" }));
  await taskTurn("parent", "approval");
  await host.close();
  arrivals = [];
  start();
  const report = await runWith("The delegated task is done.");
  expect(report.prompt).toContain("It failed: Interrupted");
  expect(arrivals).toHaveLength(1);
});

const account = (provider: string, name: string, more: object = {}) => ({
  ...{ provider, name, enabled: true, binary: "", args: [], env: [], home: "", ...more },
});
test("a task goes to another account or an agent the user added", async () => {
  await api("saveAccount", account("claude", "Work"));
  await api("saveAccount", account("codex", "Old", { enabled: false }));
  const accounts = await api<AccountEntry[]>(
    "saveAccount",
    account("acp", "OpenCode", { binary: "opencode" }),
  );
  const id = (name: string) => accounts.find((item) => item.name === name)!.id;
  const to = (args: object) => "CALL delegate_task " + JSON.stringify({ task: "SAY Done.", ...args });
  await send(
    "parent",
    [
      "CALL list_models",
      to({ account: id("Work") }),
      to({ account: id("OpenCode"), access: "approval-required" }),
      to({ provider: "codex" }),
      to({ account: id("Old") }),
      to({ account: "nobody" }),
      to({ account: id("Work"), provider: "codex" }),
    ].join("\n"),
    { model: "claude-x", effort: "high" },
  );
  const [models, , , , ...refused] = agent.answers;
  expect(JSON.parse(models.text).map((item: { name: string }) => item.name)).toEqual([
    ...["Codex", "Claude Code", "Work", "OpenCode"],
  ]);
  expect(refused.map(({ text }) => text)).toEqual([
    "Old is turned off.",
    "Unknown account. Use one from list_models.",
    "Unknown account. Use one from list_models.",
  ]);
  const tasks = (await threadsNow()).filter((thread) => thread.parent === "parent");
  expect(
    tasks.map(({ provider, account, model, effort }) => [provider, account, model, effort]).sort(),
  ).toEqual(
    [
      ["claude", id("Work"), "claude-x", "high"],
      ["acp", id("OpenCode"), "", undefined],
      ["codex", undefined, "", undefined],
    ].sort(),
  );

  // Nothing holds the added agent to a mode, so a message to it is asked about too.
  const added = tasks.find((thread) => thread.provider === "acp")!;
  const response = await post("run", {
    ...{ workspace: root, project: root, id: "other", provider: "claude", access: "auto" },
    ...{ prompt: "CALL send_message " + JSON.stringify({ thread: added.id, message: "SAY Hi" }) },
    userText: "Write to it",
  });
  let told = "";
  for await (const chunk of response.body!.pipeThrough(new TextDecoderStream())) {
    told += chunk;
    const asked = told.split("\n").find((line) => line.startsWith('{"type":"approval"'));
    if (asked) await api("respond", "other", JSON.parse(asked).value.id, { allow: false });
  }
  expect(agent.answers.at(-1)!.text).toBe("The user declined this.");
});
