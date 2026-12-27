import { expect, test } from "bun:test";
import { join } from "node:path";
import type { McpReport, ReadyServer } from "@w-code/mcp";
import { acpDetail, acpStep } from "./acp";
import type { ToolStep } from "./activity";
import { openCodeEnv } from "./opencodeAcp";
import { agents, runAgentWith, type AgentEvent, type Provider, type RunInput, type Steer } from ".";
import { subagentTracker } from "./subagents";

const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
const SECRET = "gateway-secret-value";
const launch = (provider: Provider, mode = "ok") => ({
  command: [process.execPath, fake, provider, mode],
  args: provider === "acp" ? ["acp"] : [],
  env: { GATEWAY_KEY: SECRET },
  secrets: [SECRET],
});

function run(provider: Provider, prompt: string, extra: Partial<RunInput> = {}, mode?: string) {
  const events: AgentEvent[] = [];
  const asked: string[] = [];
  const said = Promise.withResolvers<void>();
  const promise = runAgentWith(
    {
      provider,
      cwd: import.meta.dir,
      prompt,
      access: "approval-required",
      signal: new AbortController().signal,
      ask: async ({ detail }) => {
        asked.push(detail);
        return { allow: true };
      },
      ...extra,
    },
    (event) => {
      events.push(event);
      if (event.type === "text") said.resolve();
    },
    launch(provider, mode),
  );
  const text = async () => {
    await promise;
    return events.flatMap((event) => (event.type === "text" ? [event.value] : [])).join("");
  };
  return { events, asked, promise, text, said: said.promise };
}
const failureOf = (promise: Promise<unknown>) =>
  promise.then(
    () => "no failure",
    (error: Error) => error.message,
  );

test("each agent is told the thread's mode before its first prompt", async () => {
  const states = await Promise.all([
    run("kiro", "hi").text(),
    run("kiro", "hi", { access: "full-access" }).text(),
    run("fx", "hi").text(),
    run("fx", "hi", { access: "auto" }).text(),
    run("fx", "hi", { access: "full-access" }).text(),
    run("antigravity", "hi").text(),
    run("opencode", "hi").text(),
    run("opencode", "hi", { access: "full-access" }).text(),
    run("grok", "hi").text(),
    run("grok", "hi", { access: "auto" }).text(),
    run("grok", "hi", { access: "full-access" }).text(),
  ]);
  expect(states.map((text) => text.split(".")[0])).toEqual([
    "new with autopilot off",
    "new with autopilot on",
    "new with mode ask",
    "new with mode code",
    "new with mode full-access",
    "new with mode default",
    "new with model opencode/big-pickle, mode w-code-supervised",
    "new with model opencode/big-pickle, mode build",
    "new with mode default, model grok-build, effort none",
    "new with mode auto, model grok-build, effort none",
    "new with mode always-approve, model grok-build, effort none",
  ]);
});

test("disabling OpenCode background compaction preserves other compaction settings", () => {
  const env = { OPENCODE_CONFIG_CONTENT: '{"compaction":{"auto":true}}' };
  const config = (disable: boolean) => JSON.parse(openCodeEnv(env, disable).OPENCODE_CONFIG_CONTENT!);
  expect(config(true).compaction).toEqual({ auto: true, background: false });
  expect(config(false).compaction).toEqual({ auto: true });
});

test("OpenCode asks in Supervised, whatever its configuration says", () => {
  const own = '{ "model": "a/b", // mine\n "agent": { "review": { "mode": "primary" } }, }';
  const { OPENCODE_CONFIG_CONTENT } = openCodeEnv({ OPENCODE_CONFIG_CONTENT: own });
  const { model, agent } = JSON.parse(OPENCODE_CONFIG_CONTENT!);
  expect(model).toBe("a/b");
  expect(Object.keys(agent)).toEqual(["review", "w-code-supervised"]);
  const { permission } = agent["w-code-supervised"];
  // The last rule that matches counts, so the one for everything has to come first.
  expect(Object.keys(permission)[0]).toBe("*");
  expect(permission).toMatchObject({ "*": "ask", bash: "ask", edit: "ask", task: "deny" });
  expect(() => openCodeEnv({ OPENCODE_CONFIG_CONTENT: "{" })).toThrow("not valid JSON");
});

test("an agent that cannot be held to the mode gets no prompt", async () => {
  const refused = "cannot be held to this permission mode";
  const runs = [
    run("kiro", "hi", {}, "stubborn"),
    run("fx", "hi", { access: "auto" }, "no-mode"),
    run("fx", "hi", { access: "full-access" }, "no-mode"),
  ];
  for (const failure of await Promise.all(runs.map(({ promise }) => failureOf(promise))))
    expect(failure).toContain(refused);
  for (const { events } of runs) expect(events).toEqual([]);
  // Modes a provider does not list never reach it.
  expect(await failureOf(run("kiro", "hi", { access: "auto" }).promise)).toContain("cannot hold");
  expect(await failureOf(run("acp", "hi", { access: "read-only" }).promise)).toContain("cannot hold");
});

test("a turn stops when the agent leaves the mode", async () => {
  const { promise } = run("fx", "leave the mode");
  expect(await failureOf(promise)).toBe("fx left the thread's permission mode, so it was stopped.");
});

test("a change waits for the answer, and is allowed once only", async () => {
  const { asked, events, text } = run("kiro", "change it");
  expect(await text()).toBe("\nAnswered id-allow_once.");
  expect(asked).toEqual(["Edit search.ts\n\nsrc/search.ts\n- left\n+ right"]);
  const steps = events.flatMap((event) => (event.type === "tool" ? [event.value] : []));
  expect(steps.at(-1)).toMatchObject({
    name: "Edit",
    status: "completed",
    changes: [{ path: "src/search.ts", kind: "update" }],
  });
  const patches = (list: typeof events) => list.filter((event) => event.type === "patches");
  expect(patches(events)).toMatchObject([
    { value: { step: "edit-1", files: [{ path: "src/search.ts", status: "M" }] } },
  ]);
  const denied = run("kiro", "change it", { ask: async () => ({ allow: false }) });
  expect(await denied.text()).toBe("\nAnswered id-reject_once.");
  expect(patches(denied.events)).toEqual([]);
  // Nobody to ask means no.
  expect(await run("kiro", "change it", { ask: undefined }).text()).toBe("\nAnswered id-reject_once.");
});

test("an agent asks questions, and gets no for an answer when nobody is there", async () => {
  const seen: string[][] = [];
  const { text } = run("kiro", "ask me", {
    ask: async ({ questions = [] }) => {
      const asked = questions.map(({ question }) => question);
      seen.push(asked);
      // Words do not fit a port, so the form comes back.
      return {
        allow: true,
        answers: { [asked[0]]: "Postgres", [asked[1]]: seen.length > 1 ? "8080" : "any" },
      };
    },
  });
  expect(await text()).toBe('Got {"action":"accept","content":{"store_custom":"Postgres","port":8080}}');
  const form = [
    "Before I start:\n\nWhere should the index live?",
    "Which port? (a whole number)",
    "Anything else?",
  ];
  expect(seen).toEqual([form, form]);
  const skipped = run("kiro", "ask me", { ask: async () => ({ allow: false }) });
  expect(await skipped.text()).toBe('Got {"action":"decline"}');
  expect(await run("kiro", "ask me", { ask: undefined }).text()).toBe("Nobody to ask.");
});

test("Grok gets its answers, models and messages the way it takes them", async () => {
  const answers = { "Which store?": "Postgres", "Which checks?": "Unit, Lint" };
  const asked = run("grok", "ask me", { ask: async () => ({ allow: true, answers }) });
  expect(await asked.text()).toBe(
    'Got {"outcome":"accepted","answers":{"Which store?":["Other"],"Which checks?":["Unit","Lint"]},"annotations":{"Which store?":{"notes":"Postgres"}}}',
  );
  const refused = run("grok", "ask me", { ask: async () => ({ allow: false }) });
  expect(await refused.text()).toBe('Got {"outcome":"cancelled"}');

  const [first, second] = await agents.grok.models(launch("grok"));
  expect(first).toMatchObject({
    id: "grok-build",
    efforts: [{ id: "low" }, { id: "medium" }, { id: "high" }],
  });
  expect(second).toMatchObject({ id: "grok-fast", efforts: [] });
  const chosen = run("grok", "hi", { model: "grok-build", effort: "high" });
  expect(await chosen.text()).toStartWith("new with mode default, model grok-build, effort high");
  expect(chosen.events).toContainEqual({ type: "context", value: { used: 1200, window: 256000 } });

  let steer: Steer | undefined;
  const steered = run("grok", "wait", { steering: (send) => void (steer = send ?? steer) });
  await steered.said;
  expect(await steer!("be quick")).toBeTrue();
  expect(await steered.text()).toBe("Waiting.Also read: be quick");
});

test("a turn of Grok goes on without the answers it leaves out", async () => {
  // It never says that the session is loaded, or that the prompt ended.
  const { text } = run("grok", "no answer", { sessionId: "session-7", model: "grok-fast" });
  expect(await text()).toBe("Only told.");
});

test("subagents are shown with their own work, however the agent tells of them", async () => {
  const reports = {
    kiro: "The index is read twice.",
    acp: "The index is read twice.",
    fx: 'The index is read "twice…',
    opencode: "The index is read twice.",
    grok: "The index is read twice.",
  };
  for (const provider of ["kiro", "fx", "opencode", "grok", "acp"] as const) {
    const { events, text } = run(provider, "use a subagent");
    expect(await text()).toBe("Both are back.");
    const own: ToolStep[] = [];
    const track = subagentTracker((event) => {
      if (event.type === "tool" && !event.value.agent) own.push(event.value);
    });
    events.forEach(track);
    expect(new Set(own.map(({ id }) => id)).size).toBe(1);
    expect(own.at(-1)).toMatchObject({
      status: "completed",
      subagent: {
        title: "Read the search code",
        result: reports[provider],
        ...(provider === "kiro" && { kind: "reviewer" }),
        steps: provider === "fx" ? [] : [{ name: "Read", detail: "search.ts", status: "completed" }],
      },
    });
  }
});

test("Full access answers by itself, but never gives a lasting permission", async () => {
  const once = run("acp", "change it", { access: "full-access" });
  expect(await once.text()).toBe("\nAnswered id-allow_once.");
  expect(once.asked).toEqual([]);
  const lasting = run("acp", "change it only for good", { access: "full-access" });
  expect(await lasting.text()).toBe("\nAnswered id-allow_always.");
  expect(lasting.asked[0]).toContain("in every later session too");
});

test("a thread goes on with its session and does not repeat it", async () => {
  const loaded = run("acp", "hi", { sessionId: "session-7" });
  expect(await loaded.text()).toStartWith("load with ");
  expect(loaded.events).toContainEqual({ type: "session", value: "session-7" });
  expect(await run("fx", "hi", { sessionId: "session-7" }).text()).toStartWith("resume with ");
  const { promise } = run("acp", "hi", { sessionId: "session-7" }, "forgetful");
  expect(await failureOf(promise)).toContain("Start a new thread");
});

test("the model and level are set where the agent has them", async () => {
  const chosen = run("acp", "hi", { model: "small", effort: "high" });
  expect(await chosen.text()).toStartWith("new with model small, effort high.");
  const own = run("acp", "hi", { model: "default", effort: "medium" });
  expect(await own.text()).toStartWith("new with model large, effort low.");
  expect(await failureOf(run("kiro", "hi", { model: "small" }).promise)).toContain("Use its default");
  // The one the agent runs without a choice comes first.
  const efforts = [{ id: "low" }, { id: "high" }];
  expect(await agents.acp.models(launch("acp"))).toEqual([
    { id: "large", name: "Large", efforts },
    { id: "small", name: "Small", efforts },
  ]);
  expect(await agents.kiro.models(launch("kiro"))).toEqual([]);
});

test("a thread can set the other options of its agent", async () => {
  const [model] = await agents.acp.models(launch("acp", "options"));
  const named = ["build", "plan"].map((value) => ({
    value,
    name: value[0].toUpperCase() + value.slice(1),
  }));
  expect(model.options).toEqual([
    { id: "style", name: "Style", value: "build", choices: named },
    { id: "web", name: "Search the web", value: false },
  ]);
  const agentOptions = { style: "plan", web: true, gone: "x" };
  const set = run("acp", "hi", { agentOptions }, "options");
  expect(await set.text()).toStartWith("new with model large, effort low, style plan, web true.");
  // A value it no longer has is left out, and the option that holds the mode is not on offer.
  const old = run("acp", "hi", { agentOptions: { style: "gone" } }, "options");
  expect(await old.text()).toStartWith("new with model large, effort low, style build, web false.");
  const held = run("fx", "hi", { agentOptions: { mode: "full-access" } });
  expect(await held.text()).toStartWith("new with mode ask.");
  expect((await agents.fx.models(launch("fx")))[0]?.options).toBeUndefined();
});

test("commands come from the agent", async () => {
  const scope = {
    cwd: import.meta.dir,
    access: "approval-required",
    signal: new AbortController().signal,
  } as const;
  expect(await agents.fx.commands!(scope, launch("fx"))).toEqual([
    { name: "tidy", description: "Tidy up", hint: "[files]" },
  ]);
});

test("servers go to the agent, and one it cannot reach is reported", async () => {
  const servers: ReadyServer[] = [
    { name: "files", transport: { type: "stdio", command: "files", args: [], env: [] } },
    { name: "web", transport: { type: "http", url: "https://example.com/mcp", headers: [] } },
  ];
  const reports: McpReport[] = [];
  const mcp = { servers, report: (list: McpReport[]) => void reports.push(...list) };
  expect(await run("acp", "hi", { mcp }).text()).toContain("Servers: files.");
  expect(reports.map(({ name, state }) => [name, state])).toEqual([
    ["files", "unreported"],
    ["web", "failed"],
  ]);
  expect(await run("fx", "hi", { mcp }).text()).toContain("Servers: files web.");
});

test("images reach an agent that takes them", async () => {
  const images = ["data:image/png;base64,iVBORw0KGgo="];
  expect(await run("acp", "hi", { images }).text()).toContain("Images: 1.");
  expect(await failureOf(run("kiro", "hi", { images }).promise)).toBe("Kiro takes no images.");
});

test("usage and context come with the end of a turn", async () => {
  const { events, promise } = run("acp", "hi", { model: "small" });
  await promise;
  expect(events.find((event) => event.type === "usage")?.value).toMatchObject({
    input: 1000,
    output: 20,
    cachedInput: 900,
    model: "small",
  });
  expect(events).toContainEqual({ type: "context", value: { used: 1200, window: 200000 } });
  expect(events.at(-1)).toEqual({ type: "status", value: "done" });
});

test("a stopped turn is cancelled, and a message can join a running one", async () => {
  const stop = new AbortController();
  const stopped = run("acp", "wait", { signal: stop.signal });
  await stopped.said;
  stop.abort();
  expect(await failureOf(stopped.promise)).toBe("Aborted");

  let steer: Steer | undefined;
  const steered = run("kiro", "wait", { steering: (offer) => (steer = offer ?? steer) });
  await steered.said;
  expect(await steer!("Use tabs")).toBeTrue();
  expect(await steered.text()).toContain("Also read: Use tabs");
  expect(await steer!("Too late")).toBeFalse();
});

test("an agent that never answers can be stopped", async () => {
  const stop = new AbortController();
  const { promise } = run("acp", "hi", { signal: stop.signal }, "silent");
  setImmediate(() => stop.abort());
  // It settles once the process is gone.
  expect(await failureOf(promise)).not.toBe("no failure");
});

test("failures say what to do and keep secrets out", async () => {
  expect(await failureOf(run("kiro", "hi", {}, "signed-out").promise)).toBe(
    "Kiro is not signed in. Sign in under Settings → Providers.",
  );
  expect(await failureOf(run("acp", "hi", {}, "signed-out").promise)).toContain("in a terminal");
  expect(await failureOf(run("acp", "hi", {}, "future").promise)).toContain("version of ACP");
  expect(await failureOf(run("acp", "too long").promise)).toContain("max_tokens");
  const crash = await failureOf(run("acp", "crash").promise);
  expect(crash).toContain("exited with code 3: boom with");
  expect(crash).not.toContain(SECRET);
  expect(await run("acp", "hi").text()).not.toContain(SECRET);
});

test("a request shows the whole command, and a step says what the call does", () => {
  const call = {
    toolCallId: "1",
    kind: "execute",
    title: "Run tests",
    rawInput: { command: "bun test" },
  };
  expect(acpDetail(call)).toBe("bun test");
  expect(acpStep({ ...call, status: "in_progress" })).toEqual({
    id: "1",
    name: "Command",
    status: "running",
    detail: "bun test",
  });
  const edit = {
    toolCallId: "2",
    kind: "edit",
    content: [
      { type: "diff", path: "a.ts", oldText: "a\nb\n", newText: "a\nc\nd\n" },
      { type: "diff", path: "b.ts", newText: "new\n" },
    ],
  };
  expect(acpStep({ ...edit, status: "completed" })?.changes).toEqual([
    { path: "a.ts", kind: "update", added: 2, removed: 1 },
    { path: "b.ts", kind: "add", added: 1, removed: 0 },
  ]);
  expect(acpStep({ ...edit, status: "in_progress" })?.changes).toBeUndefined();
  expect(acpDetail({ title: "Send mail", rawInput: { to: "sam" } })).toContain('"to": "sam"');
});

test("Settings reads the sign-in from the CLIs that tell it", () => {
  const kiro = agents.kiro.cli.status!;
  expect(kiro.read('{"email":"sam@example.com"}\nRegion: us', 0)).toEqual({
    signedIn: true,
    user: "sam@example.com",
  });
  expect(kiro.read('{"account":null}', 1)).toEqual({ signedIn: false });
  expect(kiro.read("network down", 1)).toEqual({});
  const grok = agents.grok.cli.status!;
  expect(grok.read("You are not authenticated.", 0)).toEqual({ signedIn: false });
  expect(grok.read("You are logged in with grok.com.", 0)).toEqual({ signedIn: true });
  expect(grok.read("", 1)).toEqual({});
  const fx = agents.fx.cli.status!;
  expect(fx.read('{"auth":"missing"}', 0)).toEqual({ signedIn: false });
  expect(fx.read('{"auth":"chatgpt"}', 0)).toEqual({ signedIn: true });
});

test("a running command prints without repeating its step", async () => {
  const { events, promise } = run("kiro", "run it");
  await promise;
  const step = { id: "run-1", name: "Command", detail: "ls" };
  expect(events.filter((event) => event.type === "output" || event.type === "tool")).toEqual([
    { type: "tool", value: { ...step, status: "running" } },
    { type: "output", step: "run-1", value: "one\n", whole: true },
    { type: "output", step: "run-1", value: "one\ntwo\n", whole: true },
    { type: "tool", value: { ...step, status: "completed", output: "one\ntwo\nthree\n" } },
  ]);
});
