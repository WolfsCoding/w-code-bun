import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { runAgentWith, type AgentEvent, type Provider, type RunAccess } from "../packages/agents";
import type { McpReport, ReadyServer } from "../packages/mcp";

// Runs the installed Codex and Claude Code with a local stdio MCP server in every permission mode.
// A fake model server on this computer answers them. Both use an empty temporary home, so no
// account, no settings of the user and no real model are involved.
const base = await mkdtemp(join(tmpdir(), "wcb-mcp-cli-"));
const probe = resolve("packages/agents/fixtures/mcp-server.ts");
const SECRET = "probe-secret-value";

// The prompt says which tool the fake model calls: CALL <name> <arguments as JSON>.
const wanted = (body: unknown) => {
  const [, tool, args] = /CALL (\S+) (\{.*?\})(?=END)/.exec(JSON.stringify(body)) ?? [];
  return { tool, args: args && (JSON.parse(`"${args}"`) as string) };
};
type Frame = { type: string; [key: string]: unknown };
const events = (list: Frame[]) =>
  new Response(list.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST") return Response.json({ data: [], models: [] });
    const body = await request.json().catch(() => ({}));
    if (pathname.endsWith("/responses")) {
      const { tool, args } = wanted(body.input);
      const [namespace, name] = tool?.split("/") ?? [];
      const call = tool && !JSON.stringify(body.input).includes("function_call_output");
      const item = call
        ? {
            type: "function_call",
            id: "fc",
            call_id: "call",
            arguments: args,
            ...(name ? { namespace, name } : { name: namespace }),
          }
        : {
            type: "message",
            id: "m",
            role: "assistant",
            content: [{ type: "output_text", text: "finished" }],
          };
      const usage = {
        input_tokens: 1,
        input_tokens_details: null,
        output_tokens: 1,
        output_tokens_details: null,
        total_tokens: 2,
      };
      return events([
        { type: "response.created", response: { id: "r" } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: "r", usage } },
      ]);
    }
    if (!pathname.endsWith("/messages")) return Response.json({});
    const { tool, args } = wanted(body.messages);
    // Claude lists the tools of a server only once they were searched for, and runs them either way.
    const call =
      body.tools?.some(({ name }: { name: string }) => name === tool || name === "ToolSearch") &&
      tool &&
      !JSON.stringify(body.messages).includes('"tool_result"');
    const message = {
      id: "msg_" + crypto.randomUUID(),
      type: "message",
      role: "assistant",
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 1, output_tokens: 1 },
    };
    const [content_block, delta] = call
      ? [
          { type: "tool_use", id: "toolu_1", name: tool, input: {} },
          { type: "input_json_delta", partial_json: args },
        ]
      : [
          { type: "text", text: "" },
          { type: "text_delta", text: "finished" },
        ];
    return events([
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block },
      { type: "content_block_delta", index: 0, delta },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: call ? "tool_use" : "end_turn", stop_sequence: null },
        usage: { output_tokens: 1 },
      },
      { type: "message_stop" },
    ]);
  },
});
const url = `http://127.0.0.1:${model.port}`;

for (const key of Object.keys(process.env))
  if (/^(claude|anthropic_|openai_|codex_)/i.test(key)) delete process.env[key];
Object.assign(process.env, {
  CODEX_HOME: join(base, "codex"),
  CLAUDE_CONFIG_DIR: join(base, "claude"),
  ANTHROPIC_BASE_URL: url,
  ANTHROPIC_API_KEY: "sk-fake",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});
await Promise.all([mkdir(join(base, "codex")), mkdir(join(base, "claude"))]);

const codexPath = Bun.which("codex");
const claudePath = Bun.which("claude");
const provider = {
  model_provider: '"fake"',
  "model_providers.fake": `{name="fake",base_url="${url}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`,
};
const codexModel = Object.entries(provider).flatMap(([key, value]) => ["-c", `${key}=${value}`]);

let count = 0;
type Case = {
  provider: Provider;
  access: RunAccess;
  call?: [string, object];
  servers?: ReadyServer[];
  prompt?: string;
  sessionId?: string;
};
async function turn(
  { provider, access, call, servers = [], prompt = "Say hello", sessionId }: Case,
  executable?: string[],
) {
  const cwd = join(base, "work" + ++count);
  const log = join(base, `calls${count}.log`);
  await mkdir(cwd);
  const seen: AgentEvent[] = [];
  const reports: McpReport[] = [];
  const asked: string[] = [];
  const server: ReadyServer = {
    name: "probe",
    transport: {
      type: "stdio",
      command: process.execPath,
      args: [probe],
      env: [
        { name: "PROBE_TOKEN", value: SECRET, sensitive: true },
        { name: "PROBE_LOG", value: log, sensitive: false },
      ],
    },
  };
  await runAgentWith(
    {
      provider,
      access,
      cwd,
      model: provider === "codex" ? "gpt-test" : "claude-test",
      prompt: call ? `CALL ${call[0]} ${JSON.stringify(call[1])}END` : prompt,
      sessionId,
      signal: AbortSignal.timeout(50000),
      ask: async (request) => {
        asked.push(request.name);
        return { allow: true };
      },
      mcp: { servers: [server, ...servers], report: (items) => reports.push(...items) },
    },
    (event) => seen.push(event),
    executable ?? (provider === "codex" ? [codexPath!, ...codexModel] : [claudePath!]),
  ).then(
    () => assert.deepEqual(seen.at(-1), { type: "status", value: "done" }),
    // Claude ends an Auto turn with an error when its safety check cannot be reached.
    (error) => assert.ok(provider === "claude" && access === "auto", String(error)),
  );
  assert.ok(!JSON.stringify([seen, reports]).includes(SECRET), "a secret reached the app");
  const steps = seen.flatMap((event) => (event.type === "tool" ? event.value : []));
  return {
    asked,
    text: seen.flatMap((event) => (event.type === "text" ? event.value : [])).join(""),
    steps: steps.map((step) => step.name + " " + step.status),
    context: seen.flatMap((event) => (event.type === "context" ? event.value : [])).at(-1),
    session: seen.flatMap((event) => (event.type === "session" ? event.value : []))[0],
    output: steps.at(-1)?.output ?? "",
    ran: existsSync(log) ? (await Bun.file(log).text()).trim() : "",
    reports: Object.fromEntries(reports.map(({ name, ...state }) => [name, state])),
  };
}

const server = (name: string, command: string, args: string[]): ReadyServer => ({
  name,
  transport: { type: "stdio", command, args, env: [] },
});
const broken = server("broken", process.execPath, [probe, "fail"]);
const gone = server("gone", "no-such-command-wcb", []);
const temporary = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("wcb-mcp-"));
const checks: [string, () => Promise<void>][] = [];
const modes: RunAccess[] = [
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

if (codexPath) {
  for (const access of modes)
    for (const tool of ["echo", "look"])
      checks.push([
        `codex ${access} ${tool}`,
        async () => {
          const { ran, output, asked } = await turn({
            provider: "codex",
            access,
            call: ["mcp__probe/" + tool, { text: "hi" }],
          });
          const asks = access === "approval-required" || access === "auto-accept-edits";
          const runs = asks || access === "full-access";
          assert.deepEqual(asked, asks ? [`MCP tool ${tool} from probe`] : []);
          assert.equal(ran, runs ? tool : "");
          assert.match(
            output,
            runs
              ? /hi with a token/
              : access === "auto"
                ? /Automatic approval review failed/
                : /requires approval, but approval policy is never/,
          );
        },
      ]);
  const shell = process.platform === "win32" ? "$env:PROBE_TOKEN" : "$PROBE_TOKEN";
  checks.push(
    [
      "codex approval-required asks before a command that writes",
      async () => {
        const { asked, steps } = await turn({
          provider: "codex",
          access: "approval-required",
          call: ["exec_command", { cmd: "mkdir made" }],
        });
        assert.deepEqual(asked, ["Command"]);
        assert.equal(steps.at(-1), "Command completed");
      },
    ],
    [
      "codex resumes a session, compacts it and goes on",
      async () => {
        const codex = { provider: "codex", access: "approval-required" } as const;
        const first = await turn(codex);
        assert.equal(first.text, "finished");
        assert.ok(first.context?.used);
        const compacted = await turn({ ...codex, prompt: "/compact", sessionId: first.session });
        assert.equal(compacted.session, first.session);
        assert.equal(compacted.text, "Compacted the conversation.");
        const after = await turn({ ...codex, sessionId: first.session });
        assert.equal(after.text, "finished");
      },
    ],
    [
      "codex keeps the secret from its shell",
      async () => {
        const { output } = await turn({
          provider: "codex",
          access: "full-access",
          call: ["exec_command", { cmd: `echo "left=[${shell}]"` }],
        });
        assert.match(output, /left=\[\]/);
      },
    ],
    [
      "codex reports servers that do not start",
      async () => {
        const { reports } = await turn({
          provider: "codex",
          access: "full-access",
          servers: [broken, gone],
        });
        assert.deepEqual(reports.probe, { state: "unreported" });
        assert.equal(reports.broken.state, "failed");
        assert.equal(reports.gone.state, "failed");
      },
    ],
  );
  if (process.platform === "win32") {
    // How npm installs Codex: a batch file, whose arguments cmd.exe reads first.
    const shim = join(base, "codex.cmd");
    const quoted = codexModel.map((arg) => `"${arg.replaceAll('"', '\\"')}"`).join(" ");
    await Bun.write(shim, `@echo off\r\n"${codexPath}" ${quoted} %*\r\n`);
    checks.push([
      "codex through a batch file",
      async () => {
        const { ran, reports } = await turn(
          {
            provider: "codex",
            access: "full-access",
            call: ["mcp__probe/echo", { text: "hi" }],
            servers: [server("odd", process.execPath, [probe, 'a "b" & echo %PATH% ^|'])],
          },
          [shim],
        );
        assert.equal(ran, "echo");
        assert.deepEqual(reports.odd, { state: "unreported" });
      },
    ]);
  }
} else console.log("Codex is not installed. Skipped.");

if (claudePath) {
  for (const access of modes)
    for (const tool of ["echo", "look"])
      checks.push([
        `claude ${access} ${tool}`,
        async () => {
          // In Auto, Claude's own safety check decides. The fake model cannot answer it, so
          // nothing may run.
          const asks = access === "approval-required" || access === "auto-accept-edits";
          const runs = asks || access === "full-access";
          const { ran, asked, output, reports } = await turn({
            provider: "claude",
            access,
            call: ["mcp__probe__" + tool, { text: "hi" }],
          });
          assert.equal(ran, runs ? tool : "");
          assert.deepEqual(asked, asks ? [`MCP tool ${tool} from probe`] : []);
          if (runs) assert.match(output, /hi with a token/);
          if (access === "auto") assert.match(output, /safety check/);
          assert.deepEqual(reports.probe, { state: "connected", tools: ["echo", "look"] });
        },
      ]);
  checks.push(
    [
      "claude has no secret in its shell, and its file is gone",
      async () => {
        const { output } = await turn({
          provider: "claude",
          access: "full-access",
          call: ["Bash", { command: `echo "left=[$PROBE_TOKEN]"; cat "$TMP"/wcb-mcp-*/servers.json` }],
        });
        assert.match(output, /left=\[\]/);
        assert.doesNotMatch(output, /mcpServers|••••/);
      },
    ],
    [
      "claude reports servers that do not start",
      async () => {
        const { reports } = await turn({
          provider: "claude",
          access: "full-access",
          servers: [broken, gone],
        });
        assert.deepEqual(reports.broken, { state: "failed", error: "Connection closed" });
        assert.equal(reports.gone.state, "failed");
      },
    ],
  );
} else console.log("Claude Code is not installed. Skipped.");

const failures: string[] = [];
try {
  const before = await temporary();
  // Four at a time, as each starts a CLI and a server.
  await Promise.all(
    Array.from({ length: 4 }, async () => {
      for (let next = checks.shift(); next; next = checks.shift()) {
        const [name, check] = next;
        try {
          await check();
          console.log("ok   " + name);
        } catch (error) {
          failures.push(name);
          console.log(`FAIL ${name}\n${error instanceof Error ? error.message : error}`);
        }
      }
    }),
  );
  assert.deepEqual(
    (await temporary()).filter((name) => !before.includes(name) && !base.endsWith(name)),
    [],
  );
} finally {
  await model.stop(true);
  await rm(base, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
assert.deepEqual(failures, []);
console.log("Both CLIs verified with an MCP server.");
