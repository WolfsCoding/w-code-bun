// Runs the installed Claude Code on commands it leaves in the background, behind the host. Its model is
// a server in this script, and its settings are in a temporary folder, so no account is used.
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { fixture } from "../../fixtures/fixture";
import { startHost } from "../../../packages/host";
import { runAgentWith } from "../../../packages/agents";
import type { AgentEvents, WireEvent } from "../../../packages/protocol";

const claude = Bun.which("claude");
if (!claude) {
  console.log("Claude Code is not installed. Skipped.");
  process.exit(0);
}

type Block =
  { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };
type Content = { type: string; text?: string; content?: unknown };
type Asked = {
  model: string;
  tools?: { name: string }[];
  messages: { role: string; content: string | Content[] }[];
};
const project = await fixture();
const { profile, root } = project;
const file = (id: string) => join(profile, id);
const command = join(profile, "command.ts");
await Bun.write(
  command,
  `console.log("pid " + process.pid);
while (!(await Bun.file(process.argv[2]).exists())) await Bun.sleep(30);
console.log("finished");`,
);
const slash = (path: string) => path.replaceAll("\\", "/");
const bash = (id: string, background: boolean): Block => ({
  type: "tool_use",
  name: "Bash",
  input: {
    command: `"${slash(process.execPath)}" "${slash(command)}" "${slash(file(id))}"`,
    description: "Run " + id,
    ...(background ? { run_in_background: true } : { timeout: 600000 }),
  },
});
/** What the model says: it runs what the last message names, and tells what it read otherwise. */
function reply({ messages, tools }: Asked): Block {
  // Claude Code can add messages of its own after the user's.
  const parts: Content[] = messages
    .slice(messages.findLastIndex((message) => message.role === "assistant") + 1)
    .flatMap(({ content }) =>
      typeof content === "string" ? [{ type: "text", text: content }] : content,
    )
    .filter(({ text }) => !text?.includes("<system-reminder>") || text.includes("task-notification"));
  const result = parts.find((part) => part.type === "tool_result");
  const read = JSON.stringify(result ? result.content : parts);
  const all = JSON.stringify(messages);
  if (result) {
    const id = /running in background with ID: (\w+)/.exec(read)?.[1];
    if (id && all.includes("AWAIT"))
      return {
        type: "tool_use",
        name: tools!.find((tool) => tool.name.endsWith("background_wait"))!.name,
        input: { ids: [id] },
      };
    const said = parts.find((part) => part.type === "text" && part.text?.includes("Hurry"));
    return { type: "text", text: said ? "Hurrying" : "Started" };
  }
  const text = parts.map((part) => part.text ?? "").join("\n");
  const [, verb, id] = /(RUN|AWAIT|BLOCK) (\w+)/.exec(text.split("Current request:").at(-1)!) ?? [];
  if (/completed|failed/.test(text) && text.includes("task-notification"))
    return { type: "text", text: "Woken" };
  if (verb) return bash(id, verb !== "BLOCK");
  return { type: "text", text: "Answer to " + text.trim() };
}
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/messages"))
      return Response.json({}, { status: 404 });
    const asked = (await request.json()) as Asked;
    const block: Block = asked.tools?.some((tool) => tool.name === "Bash")
      ? reply(asked)
      : { type: "text", text: "{}" };
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const id = crypto.randomUUID().slice(0, 8);
    const [empty, delta] =
      block.type === "text"
        ? [
            { type: "text", text: "" },
            { type: "text_delta", text: block.text },
          ]
        : [
            { type: "tool_use", id: "toolu_" + id, name: block.name, input: {} },
            { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          ];
    return new Response(
      event("message_start", {
        message: {
          ...{ id: "msg_" + id, type: "message", role: "assistant", model: asked.model, content: [] },
          ...{ stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
        },
      }) +
        event("content_block_start", { index: 0, content_block: empty }) +
        event("content_block_delta", { index: 0, delta }) +
        event("content_block_stop", { index: 0 }) +
        event("message_delta", {
          delta: {
            stop_reason: block.type === "text" ? "end_turn" : "tool_use",
            stop_sequence: null,
          },
          usage: { output_tokens: 5 },
        }) +
        event("message_stop", {}),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const env: Record<string, string | undefined> = {};
for (const name of Object.keys(process.env)) if (/^(CLAUDE|ANTHROPIC)/.test(name)) env[name] = undefined;
const home = join(profile, "claude");
await mkdir(home);
Object.assign(env, {
  CLAUDE_CONFIG_DIR: home,
  ANTHROPIC_BASE_URL: "http://127.0.0.1:" + model.port,
  ANTHROPIC_API_KEY: "sk-ant-none",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
  DISABLE_TELEMETRY: "1",
  DISABLE_AUTOUPDATER: "1",
});
const host = startHost({
  ...project,
  assets: resolve("examples/frontend"),
  run: (input, emit) => runAgentWith(input, emit, { command: [claude], env }),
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
async function read(answer: Promise<Response>) {
  const text = await (await answer).text();
  const events = text
    .trim()
    .split("\n")
    .map((line) => JSON.parse(line) as WireEvent);
  const last = events.at(-1)!;
  return {
    text: events.flatMap((event) => (event.type === "text" ? event.value : [])).join(""),
    last,
  };
}
const run = (id: string, prompt: string) =>
  read(
    post("run", {
      ...{ workspace: root, id, provider: "claude", access: "full-access", model: "claude-sonnet-5-6" },
      ...{ prompt, userText: prompt },
    }),
  );
async function until(done: (events: AgentEvents) => boolean) {
  for (let seen = -1; ;) {
    const events = await api<AgentEvents>("agentEvents", seen);
    if (done(events)) return events;
    seen = events.version;
  }
}
const left = ({ commands }: AgentEvents, thread: string) =>
  commands.find((item) => item.thread === thread)?.commands ?? [];
const alive = (pid: number) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};
/** The process of the only command a thread has. */
async function pidOf(thread: string) {
  const [{ id }] = left(await api("agentEvents", -1), thread);
  for (;;) {
    const pid = Number(/pid (\d+)/.exec(await api("commandOutput", thread, id))?.[1]);
    if (!pid) continue;
    assert.ok(alive(pid));
    return pid;
  }
}

const timeout = setTimeout(() => {
  console.error("Timed out.");
  void host.close().then(() => process.exit(1));
}, 55_000);
/** Each part has a thread of its own, so they run side by side. */
const parts: Record<string, () => Promise<void>> = {
  async "a command outlives its turn and its end wakes Claude"() {
    assert.equal((await run("wakes", "RUN build")).text, "Started");
    const pid = await pidOf("wakes");
    assert.match((await run("wakes", "And now?")).text, /Answer to And now\?/);
    assert.ok(alive(pid));
    await Bun.write(file("build"), "");
    const { turns } = await until(({ turns }) => turns.some((turn) => turn.thread === "wakes"));
    const turn = turns.find((turn) => turn.thread === "wakes")!;
    assert.match(turn.userText, /"Run build" completed/);
    const woken = await read(
      post("follow", { workspace: root, id: "wakes", turnId: turn.id }) as Promise<Response>,
    );
    assert.equal(woken.text, "Woken");
    assert.equal(woken.last.type, "end");
    await until((events) => !left(events, "wakes").length);
  },
  async "a turn waits for a command it marked"() {
    const over = run("waits", "AWAIT login");
    await until((events) => !!left(events, "waits")[0]?.waiting);
    await Bun.write(file("login"), "");
    const { text, last } = await over;
    assert.match(text, /Started[^]*Woken/);
    assert.equal(last.type, "end");
  },
  async "a message moves the command that holds it up"() {
    const over = run("moves", "BLOCK stuck");
    while (!(await api<boolean>("steer", "moves", { text: "Hurry", prompt: "Hurry" })))
      await Bun.sleep(100);
    assert.match((await over).text, /Hurry/);
    const pid = await pidOf("moves");
    const [{ id }] = left(await api("agentEvents", -1), "moves");
    await api("stopCommand", "moves", id);
    await until((events) => !left(events, "moves").length);
    // Claude Code reports the end of a command just before it kills it.
    for (let i = 0; i < 100 && alive(pid); i++) await Bun.sleep(20);
    assert.equal(alive(pid), false);
  },
  async "stopping the thread ends its command"() {
    await run("stops", "RUN serve");
    const pid = await pidOf("stops");
    await api("cancel", "stops");
    assert.equal(alive(pid), false);
  },
};
let failed = false;
try {
  await api("init");
  await Promise.all(
    Object.entries(parts).map(([name, part]) =>
      part().then(
        () => console.log("ok   " + name),
        (error) => {
          failed = true;
          console.log("FAIL " + name, error);
        },
      ),
    ),
  );
  await run("closes", "RUN last");
  const pid = await pidOf("closes");
  await host.close();
  assert.equal(alive(pid), false);
  console.log("ok   closing the host ends every command");
} finally {
  clearTimeout(timeout);
  await host.close();
  await model.stop(true);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
process.exit(failed ? 1 : 0);
