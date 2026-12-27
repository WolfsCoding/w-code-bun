import { strict as assert } from "node:assert";
import { existsSync } from "node:fs";
import { mkdir, mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import {
  agentCommands,
  createCodexPool,
  runAgentWith,
  type AgentEvent,
  type AgentRequest,
  type Provider,
  type RunAccess,
} from "../../src";
import { projectSetup } from "../../src/claudeSetup";
import type { ToolCall } from "../../src/toolCalls";
import { agentServer, agentTool } from "@w-code/server/agents/agentServer";
import { mcpRelay, relayPath } from "@w-code/server/mcp/relay";
import { skillStore } from "@w-code/server/agents/skills";
import type { McpReport, ReadyServer } from "@w-code/mcp";
import { repoPath } from "@w-code/testing/repo";

// Runs the installed Codex and Claude Code with a local stdio MCP server in every permission mode.
// A fake model server on this computer answers them. Both use an empty temporary home, so no
// account, no settings of the user and no real model are involved.
const base = await mkdtemp(join(tmpdir(), "wcb-mcp-cli-"));
const probe = repoPath("packages/agents/src/fixtures/mcp-server.ts");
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
/** Everything the CLIs sent to the model. */
const prompts: string[] = [];
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST") return Response.json({ data: [], models: [] });
    const body = await request.json().catch(() => ({}));
    prompts.push(JSON.stringify(body));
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
// Servers of the agents' own settings. Each leaves a file in the folder of the turn it starts for.
const ownServer = (name: string) => ({
  command: process.execPath,
  args: ["-e", `await Bun.write("started-${name}", ""); await import(${JSON.stringify(probe)})`],
});
const codexOwn = ["mine", "given"].map((name) => {
  const { command, args } = ownServer(name);
  return `[mcp_servers.${name}]\ncommand = ${JSON.stringify(command)}\nargs = ${JSON.stringify(args)}\n`;
});
// Each skill says in its text whose it is.
const skill = (owner: string, name: string) =>
  `---\nname: ${name}\ndescription: Probe\n---\nThis is ${name} of ${owner}.\n`;
await Promise.all([
  Bun.write(join(base, "codex/config.toml"), codexOwn.join("\n")),
  Bun.write(
    join(base, "claude/.claude.json"),
    JSON.stringify({ mcpServers: { "My one": ownServer("mine"), given: ownServer("given") } }),
  ),
  ...["codex", "claude"].flatMap((agent) =>
    ["mine-only", "in-both"].map((name) =>
      Bun.write(join(base, agent, "skills", name, "SKILL.md"), skill("the user", name)),
    ),
  ),
]);
const store = skillStore(join(base, "library"), undefined);
for (const name of ["given-one", "in-both", "by-hand"])
  await store.save({
    name,
    description: "Probe",
    automatic: name !== "by-hand",
    body: `This is ${name} of W Code.`,
    written: [{ path: "more.md", content: "the rest of it", encoding: "utf8" }],
    removed: [],
  });
const library = await store.folder();

const codexPath = Bun.which("codex");
const claudePath = Bun.which("claude");
const provider = {
  model_provider: '"fake"',
  "model_providers.fake": `{name="fake",base_url="${url}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`,
};
const codexModel = Object.entries(provider).flatMap(([key, value]) => ["-c", `${key}=${value}`]);

// W Code's own server, with one tool that waits longer than Codex lets a call take by default.
const app = agentServer();
const used: string[] = [];
app.register(
  agentTool({
    name: "greet",
    description: "Greets",
    effect: "app",
    always: true,
    fields: { seconds: { type: "integer" } },
    async run({ seconds = 0 }, { access }) {
      await Bun.sleep(seconds * 1000);
      used.push(access);
      return "greetings from w-code";
    },
  }),
);
const own = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request, server) {
    server.timeout(request, 0);
    return new URL(request.url).pathname === relayPath ? relay.fetch(request) : app.fetch(request);
  },
});
const relay = mcpRelay();

let count = 0;
type Case = {
  provider: Provider;
  access: RunAccess;
  call?: [string, object];
  servers?: ReadyServer[];
  prompt?: string;
  sessionId?: string;
  /** Whether the run also gets W Code's own server. */
  own?: boolean;
  /** A server the host may start for the run. */
  relayed?: ReadyServer;
  /** Runs the CLI with the user's own setup, as it is outside W Code. */
  bare?: boolean;
};
async function turn(
  { provider, access, call, servers = [], prompt = "Say hello", sessionId, ...options }: Case,
  executable?: string[],
) {
  const cwd = join(base, "work" + ++count);
  const log = join(base, `calls${count}.log`);
  await mkdir(cwd);
  for (const folder of [".agents", ".claude"])
    await Bun.write(join(cwd, folder, "skills/house/SKILL.md"), skill("the project", "house"));
  const seen: AgentEvent[] = [];
  const reports: McpReport[] = [];
  const asked: string[] = [];
  const calls: ToolCall[] = [];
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
  const signal = AbortSignal.timeout(options.own ? 100000 : 50000);
  const ask = async (request: AgentRequest) => {
    asked.push(request.name);
    return { allow: true };
  };
  if (options.own) {
    const caller = { thread: "t", turn: "t", root: cwd, provider, access, delegate: false, signal, ask };
    servers = [app.admit(caller, "http://127.0.0.1:" + own.port).server, ...servers];
  }
  const report = (items: McpReport[]) => void reports.push(...items);
  const joined =
    options.relayed &&
    relay.join({ servers: [options.relayed], report }, provider, base, "http://127.0.0.1:" + own.port);
  await runAgentWith(
    {
      provider,
      access,
      cwd,
      model: provider === "codex" ? "gpt-test" : "claude-test",
      prompt: call ? `CALL ${call[0]} ${JSON.stringify(call[1])}END` : prompt,
      sessionId,
      signal,
      ask,
      mcp: {
        report,
        servers: [server, ...servers],
        ...joined?.mcp,
        called: (item) => calls.push(item),
      },
      skills: options.bare ? undefined : library,
    },
    (event) => seen.push(event),
    executable ?? (provider === "codex" ? [codexPath!, ...codexModel] : [claudePath!]),
  ).then(
    () => assert.deepEqual(seen.at(-1), { type: "status", value: "done" }),
    // Claude ends an Auto turn with an error when its safety check cannot be reached.
    (error) => assert.ok(provider === "claude" && access === "auto", String(error)),
  );
  joined?.end();
  assert.ok(!JSON.stringify([seen, reports]).includes(SECRET), "a secret reached the app");
  const steps = seen.flatMap((event) => (event.type === "tool" ? event.value : []));
  return {
    asked,
    text: seen.flatMap((event) => (event.type === "text" ? event.value : [])).join(""),
    steps: steps.map((step) => step.name + " " + step.status),
    context: seen.flatMap((event) => (event.type === "context" ? event.value : [])).at(-1),
    session: seen.flatMap((event) => (event.type === "session" ? event.value : []))[0],
    calls,
    started: (await readdir(cwd)).filter((name) => name.startsWith("started-")).sort(),
    log: basename(log),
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
const withApps = server("apps", process.execPath, [repoPath("packages/mcp/src/fixtures/app-server.ts")]);
/** Both CLIs pass on what an app needs of a call. */
async function checkApp(provider: Provider, tool: string) {
  const { calls } = await turn({
    ...{ provider, access: "full-access", servers: [withApps] },
    call: [tool, { text: "hi" }],
  });
  assert.equal(calls.length, 1);
  const { server, tool: name, input, result } = calls[0];
  assert.deepEqual([server, name, input], ["apps", "chart", { text: "hi" }]);
  assert.deepEqual(result.structuredContent, { calls: 1 });
}
const temporary = async () => (await readdir(tmpdir())).filter((name) => name.startsWith("wcb-mcp-"));
const checks: [string, () => Promise<void>][] = [];
const modes: RunAccess[] = [
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];

const trusted = (await projectSetup(base)).sources !== "user";
if (!trusted) console.log("Claude's project skills are checked in Full access only.");
for (const [provider, path] of [
  ["codex", codexPath],
  ["claude", claudePath],
] as const)
  for (const access of path ? (["approval-required", "full-access"] as const) : []) {
    // Settings in a folder above the temporary one can keep Claude from a project's skills.
    const house = provider === "codex" || access === "full-access" || trusted;
    /** What the model was sent in one turn, with the paths written as here. */
    const sent = async (prompt: string, bare?: boolean) => {
      const mark = crypto.randomUUID();
      await turn({ provider, access, bare, prompt: `${prompt} ${mark}` });
      const told = prompts.filter((text) => text.includes(mark)).join("\n");
      return told.replaceAll("\\\\\\\\", "/").replaceAll("\\\\", "/");
    };
    checks.push(
      [
        `${provider} ${access} starts no server of the user's own setup`,
        async () => {
          const all = await turn({ provider, access, bare: true });
          assert.deepEqual(all.started, ["started-given", "started-mine"]);
          const servers = [server("given", process.execPath, [probe])];
          const { started, reports } = await turn({ provider, access, servers });
          assert.deepEqual(started, []);
          assert.equal(reports.given.state, provider === "codex" ? "unreported" : "connected");
        },
      ],
      [
        `${provider} ${access} is told of W Code's and the project's skills only`,
        async () => {
          const all = await sent("Hello", true);
          assert.match(all, /mine-only/);
          assert.doesNotMatch(all, /given-one/);
          const told = await sent("Hello");
          for (const name of ["w-code:given-one", "w-code:in-both", ...(house ? ["house"] : [])])
            assert.ok(told.includes(`- ${name}:`), name + " is missing");
          for (const name of ["mine-only", "in-both"])
            assert.ok(!told.includes(`- ${name}:`), name + " is the user's own");
          assert.ok(!told.includes("by-hand"), "a skill for its command only is offered to the model");
        },
      ],
      [
        `${provider} ${access} offers these skills as commands`,
        async () => {
          const cwd = join(base, `menu-${provider}-${access}`);
          for (const folder of [".agents", ".claude"])
            await Bun.write(join(cwd, folder, "skills/house/SKILL.md"), skill("the project", "house"));
          const signal = AbortSignal.timeout(50000);
          const offered = await agentCommands(
            provider,
            { cwd, access, signal, skills: library },
            { command: [path!] },
          );
          const names = offered.map(({ name }) => name);
          const ours = names
            .filter((name) => /given-one|in-both|by-hand|mine-only|house/.test(name))
            .sort();
          // Claude is asked for these before a turn, with the project trusted as below Full access.
          const project = provider === "codex" || trusted ? ["house"] : [];
          assert.deepEqual(ours, ["by-hand", "given-one", ...project, "in-both"]);
        },
      ],
      [
        `${provider} ${access} is given a skill by its command`,
        async () => {
          assert.match(await sent("/given-one now"), /This is given-one of W Code/);
          assert.match(await sent("/by-hand now"), /This is by-hand of W Code/);
          const both = await sent("/in-both now");
          assert.match(both, /This is in-both of W Code/);
          assert.doesNotMatch(both, /This is in-both of the user/);
          if (house) assert.match(await sent("/house now"), /This is house of the project/);
        },
      ],
    );
  }
if (claudePath)
  for (const access of ["approval-required", "full-access"] as const)
    checks.push([
      `claude ${access} reads the other files of a skill`,
      async () => {
        const file_path = join(library, "skills/given-one/more.md");
        const { output } = await turn({ provider: "claude", access, call: ["Read", { file_path }] });
        assert.match(output, /the rest of it/);
      },
    ]);

// The CLI asks nobody about W Code's own tools. The server does, where the mode wants it.
for (const [provider, path, call] of [
  ["codex", codexPath, "mcp__w_code/greet"],
  ["claude", claudePath, "mcp__w-code__greet"],
] as const)
  for (const access of path ? modes.slice(1) : [])
    checks.push([
      `${provider} ${access} calls W Code's own tool`,
      async () => {
        const seconds = access === "full-access" ? 65 : 0;
        const { asked, output } = await turn({ provider, access, call: [call, { seconds }], own: true });
        const asks = access === "approval-required" || access === "auto-accept-edits";
        assert.deepEqual(asked, asks ? ["W Code tool greet"] : []);
        assert.match(output, /greetings from w-code/);
        assert.ok(used.includes(access));
      },
    ]);
if (codexPath) {
  checks.push([
    "codex shared threads keep their own tool credentials",
    async () => {
      const cwd = join(base, "shared");
      await mkdir(cwd);
      const pool = createCodexPool();
      const labels = Array.from({ length: 19 }, (_, i) => "thread-" + i);
      const received: string[] = [];
      app.register(
        agentTool({
          name: "identify",
          description: "Identify the calling thread",
          effect: "read",
          fields: { label: { type: "string" } },
          async run({ label }, { thread }) {
            received.push(thread + "=" + label);
            return "confirmed";
          },
        }),
      );
      try {
        const sessions = await Promise.all(
          labels.map(async (thread) => {
            const signal = AbortSignal.timeout(30000);
            const caller = {
              thread,
              turn: thread,
              root: cwd,
              provider: "codex",
              access: "full-access",
              delegate: false,
              signal,
              ask: async () => ({ allow: true }),
            } as const;
            const local = app.admit(caller, "http://127.0.0.1:" + own.port);
            let session: string | undefined;
            try {
              await runAgentWith(
                {
                  ...caller,
                  cwd,
                  skills: library,
                  model: "gpt-test",
                  prompt: "CALL mcp__w_code/identify " + JSON.stringify({ label: thread }) + "END",
                  codexPool: { pool, account: "default" },
                  mcp: { servers: [local.server], report: () => {} },
                },
                (event) => {
                  if (event.type === "session") session = event.value;
                },
                [codexPath, ...codexModel],
              );
              assert.ok(session);
              return session;
            } finally {
              local.end();
            }
          }),
        );
        assert.equal(new Set(sessions).size, labels.length);
        assert.deepEqual(received.sort(), labels.map((label) => label + "=" + label).sort());
      } finally {
        await pool.close();
      }
    },
  ]);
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
    ["codex tells what an app needs", () => checkApp("codex", "mcp__apps/chart")],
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
    ["claude tells what an app needs", () => checkApp("claude", "mcp__apps__chart")],
    [
      "claude starts a relayed server on its first call",
      async () => {
        const starts = join(base, "starts.log");
        const started = async () => (await Bun.file(starts).text()).trim().split("\n").length;
        const lazy: ReadyServer = {
          name: "lazy",
          transport: {
            type: "stdio",
            command: process.execPath,
            args: [probe],
            env: [
              { name: "PROBE_TOKEN", value: SECRET, sensitive: true },
              { name: "PROBE_STARTS", value: starts, sensitive: false },
            ],
          },
        };
        const claude = { provider: "claude", access: "full-access", relayed: lazy } as const;
        await turn(claude);
        await relay.learned();
        assert.equal(await started(), 2);
        const { reports } = await turn(claude);
        assert.deepEqual(reports.lazy, { state: "connected", tools: ["echo", "look"] });
        assert.equal(await started(), 2);
        const { output } = await turn({ ...claude, call: ["mcp__lazy__echo", { text: "hi" }] });
        assert.match(output, /hi with a token/);
        assert.equal(await started(), 3);
      },
    ],
    [
      "claude tells which tools have no app",
      async () => {
        const call: Case["call"] = ["mcp__probe__look", { text: "hi" }];
        const { ran, calls } = await turn({ provider: "claude", access: "full-access", call });
        assert.equal(ran, "look");
        assert.deepEqual(calls, []);
      },
    ],
    [
      "claude has no secret in its shell, and its file is gone",
      async () => {
        const { output, log } = await turn({
          provider: "claude",
          access: "full-access",
          call: ["Bash", { command: `echo "left=[$PROBE_TOKEN]"; cat "$TMP"/wcb-mcp-*/servers.json` }],
        });
        assert.match(output, /left=\[\]/);
        // The files of turns that start at the same time can still be there.
        assert.ok(!output.includes(log));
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

// An argument runs only the checks with that text in their names.
for (const item of checks.splice(0)) if (item[0].includes(process.argv[2] ?? "")) checks.push(item);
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
  await Promise.all([model.stop(true), own.stop(true)]);
  await rm(base, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
assert.deepEqual(failures, []);
console.log("Both CLIs verified with an MCP server.");
