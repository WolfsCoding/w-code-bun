import { describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { McpReport, ReadyServer } from "../mcp";
import {
  buildArgs,
  runAgentWith,
  type AgentEvent,
  type AgentRequest,
  type Provider,
  type RunAccess,
  type RunInput,
} from "./index";
import {
  claudeConfig,
  codexReports,
  prepareServers,
  redactEvents,
  redactor,
  sweepServerFolders,
  withServers,
} from "./mcp";
import { permission } from "./requests";
import { textArgs } from "./textGeneration";

const notes: ReadyServer = {
  name: "notes",
  transport: {
    type: "stdio",
    command: "C:\\Program Files\\notes.exe",
    args: ["--say", 'a "b" & %PATH%'],
    env: [
      { name: "NOTES_TOKEN", value: "stdio-secret", sensitive: true },
      { name: "MODE", value: "fast", sensitive: false },
    ],
  },
};
const tracker: ReadyServer = {
  name: "tracker",
  transport: {
    type: "http",
    url: "https://tracker.example/mcp",
    headers: [
      { name: "Authorization", value: "Bearer http-secret", sensitive: true },
      { name: "X-Team", value: "orbit", sensitive: false },
    ],
  },
};
const mcp = { servers: [notes, tracker], report: () => {} };
const modes: RunAccess[] = [
  "read-only",
  "approval-required",
  "auto-accept-edits",
  "auto",
  "full-access",
];
const input = (provider: Provider, access: RunAccess): RunInput => ({
  provider,
  access,
  cwd: import.meta.dir,
  prompt: "x",
  signal: new AbortController().signal,
});
const after = (args: string[], flag: string) => args[args.indexOf(flag) + 1];
const settings = (args: string[]) => args.filter((_, i) => args[i - 1] === "-c");

test("without servers each CLI starts with the arguments it always had", async () => {
  const expected = {
    codex:
      "--json --skip-git-repo-check --ignore-user-config -c features.plugins=false -c features.hooks=false " +
      "-c sandbox_mode=danger-full-access -c approval_policy=never -",
    claude:
      "--output-format stream-json --verbose --include-partial-messages --restricted --strict-mcp-config " +
      "--disable-slash-commands --tools Read,Grep,Glob,LS,Edit,MultiEdit,Write,NotebookEdit,Bash,PowerShell,AskUserQuestion " +
      "--permission-mode manual --permission-prompts host --permission-prompt-tool stdio " +
      "--allowedTools Read,Grep,Glob,LS,Edit,MultiEdit,Write,NotebookEdit,Bash,PowerShell --input-format stream-json --replay-user-messages",
  };
  for (const provider of ["codex", "claude"] as const) {
    let text = "";
    await runAgentWith(
      { ...input(provider, "full-access"), ask: async () => ({ allow: false }) },
      (event) => {
        if (event.type === "text") text += event.value;
      },
      [process.execPath, join(import.meta.dir, "fixtures", "fake-cli.ts"), provider, "ok"],
    );
    const first = provider === "codex" ? "exec " : "-p ";
    expect(text).toBe(`args=${first}${expected[provider]}|prompt=x`);
  }
});

describe("arguments", () => {
  for (const access of modes) {
    test(`codex, ${access}: refuses or reviews MCP tools unless the thread has full access`, () => {
      const plain = buildArgs(input("codex", access));
      const { args, env, refused } = withServers(plain, input("codex", access), mcp, "", {});
      const approval = access === "full-access" ? "approve" : "prompt";
      const added = [
        String.raw`mcp_servers.notes.command="C:\u005cProgram\u0020Files\u005cnotes.exe"`,
        String.raw`mcp_servers.notes.args=["--say","a\u0020\u0022b\u0022\u0020\u0026\u0020\u0025PATH\u0025"]`,
        `mcp_servers.notes.env={"MODE"="fast"}`,
        `mcp_servers.notes.env_vars=["NOTES_TOKEN"]`,
        `mcp_servers.notes.default_tools_approval_mode="${approval}"`,
        `mcp_servers.tracker.url="https://tracker.example/mcp"`,
        `mcp_servers.tracker.http_headers={"X-Team"="orbit"}`,
        `mcp_servers.tracker.env_http_headers={"Authorization"="WCB_MCP_1"}`,
        `mcp_servers.tracker.default_tools_approval_mode="${approval}"`,
        "mcp_optional_startup_grace_ms=10000",
        `shell_environment_policy.exclude=["NOTES_TOKEN","WCB_MCP_1"]`,
      ];
      expect(settings(args)).toEqual([...added, ...settings(plain)]);
      expect(args.filter((arg) => arg !== "-c" && !added.includes(arg))).toEqual(
        plain.filter((arg) => arg !== "-c"),
      );
      expect(args).toContain("--ignore-user-config");
      expect(env).toMatchObject({ NOTES_TOKEN: "stdio-secret", WCB_MCP_1: "Bearer http-secret" });
      expect(refused).toEqual([]);
    });

    test(`claude, ${access}: loads only these servers and allows them unasked with full access only`, () => {
      const plain = buildArgs(input("claude", access));
      const { args, env } = withServers(plain, input("claude", access), mcp, "servers.json", {});
      const allowed = after(plain, "--allowedTools");
      expect(after(args, "--strict-mcp-config")).toBe("--mcp-config");
      expect(after(args, "--mcp-config")).toBe("servers.json");
      expect(after(args, "--allowedTools")).toBe(
        access === "full-access" ? allowed + ",mcp__notes,mcp__tracker" : allowed,
      );
      expect(after(args, "--permission-mode")).toBe(after(plain, "--permission-mode"));
      expect(args).toContain("--restricted");
      expect(args.length).toBe(plain.length + 2);
      expect(env).toEqual({});
    });
  }

  test("a hidden skill is switched off by name, with nothing cmd.exe would act on", () => {
    const disabledSkills = ["plugin:ship", 'a "b" & é'];
    const given = (provider: Provider) => {
      const target = input(provider, "full-access");
      return withServers(buildArgs(target), target, { ...mcp, disabledSkills }, "servers.json", {}).args;
    };
    const setting = settings(given("codex")).find((item) => item.startsWith("skills."))!;
    expect(Bun.TOML.parse(setting)).toEqual({
      skills: { config: disabledSkills.map((name) => ({ name, enabled: false })) },
    });
    const claude = after(given("claude"), "--settings")!;
    expect(JSON.parse(claude)).toEqual({
      skillOverrides: { "plugin:ship": "off", 'a "b" & é': "off" },
    });
    for (const text of [setting, claude]) expect(text).toMatch(/^[\w"{}[\]:=,.\\-]+$/);
  });

  test("secrets are on no command line", () => {
    for (const provider of ["codex", "claude"] as const) {
      const args = buildArgs(input(provider, "full-access"));
      expect(
        withServers(args, input(provider, "full-access"), mcp, "servers.json", {}).args.join(" "),
      ).not.toMatch(/stdio-secret|http-secret/);
    }
    expect(JSON.parse(claudeConfig(mcp)).mcpServers).toEqual({
      notes: {
        type: "stdio",
        command: "C:\\Program Files\\notes.exe",
        args: ["--say", 'a "b" & %PATH%'],
        env: { NOTES_TOKEN: "stdio-secret", MODE: "fast" },
      },
      tracker: {
        type: "http",
        url: "https://tracker.example/mcp",
        headers: { Authorization: "Bearer http-secret", "X-Team": "orbit" },
      },
    });
  });

  test("codex does without a server whose secret would change Codex, the shell or another server", () => {
    const named = (name: string, variable: string, value = "stdio-secret"): ReadyServer => ({
      name,
      transport: {
        type: "stdio",
        command: "a",
        args: [],
        env: [{ name: variable, value, sensitive: true }],
      },
    });
    const servers = [
      named("one", "API_KEY"),
      named("same", "API_KEY"),
      named("two", "api_key", "different"),
      named("images", "OPENAI_API_KEY"),
      named("github", "GH_TOKEN"),
      named("shared", "SHARED"),
    ];
    const { args, env, refused } = withServers(
      buildArgs(input("codex", "full-access")),
      input("codex", "full-access"),
      { ...mcp, servers },
      "",
      { GH_TOKEN: "mine", SHARED: "stdio-secret" },
    );
    expect(refused.map((item) => item.name)).toEqual(["two", "images", "github"]);
    expect(JSON.stringify(refused)).not.toMatch(/stdio-secret|different"|mine/);
    expect(Object.keys(env)).toEqual(["API_KEY", "SHARED", "RUST_LOG"]);
    // The shell keeps what the user's environment already gives it.
    expect(args).toContain('shell_environment_policy.exclude=["API_KEY"]');
    expect(args.join(" ")).not.toMatch(/mcp_servers\.(two|images|github)/);
  });

  test("titles and commit messages get no servers", () => {
    const files = { instructions: "i", schema: "s" };
    for (const provider of ["codex", "claude"] as const)
      expect(textArgs({ provider, keys: ["title"] }, files).join(" ")).not.toMatch(
        /mcp_servers|--mcp-config/,
      );
  });
});

describe("permission", () => {
  const frame = (tool_name: string) => ({
    request_id: "one",
    request: { subtype: "can_use_tool", tool_name, input: { text: "hi" } },
  });
  test("claude's question about an MCP tool reaches the user, and only for a server of the turn", async () => {
    const asked: string[] = [];
    const ask = async (request: { name: string; detail: string }) => {
      asked.push(request.name + " " + request.detail.replace(/\s/g, ""));
      return { allow: true };
    };
    for (const access of modes) {
      const run = { ...input("claude", access), mcp, ask };
      const reply = await permission(frame("mcp__notes__add__note"), run);
      expect(reply.behavior).toBe(access === "read-only" ? "deny" : "allow");
      expect((await permission(frame("mcp__other__add"), run)).behavior).toBe("deny");
    }
    expect(asked).toEqual(Array(4).fill('MCP tool add__note from notes {"text":"hi"}'));
    const declined = {
      ...input("claude", "approval-required"),
      mcp,
      ask: async () => ({ allow: false }),
    };
    expect((await permission(frame("mcp__notes__add"), declined)).behavior).toBe("deny");
  });
});

describe("reports", () => {
  test("codex's log names the servers that failed", () => {
    const log = [
      `2026-01-01T00:00:00Z  WARN codex_mcp::rmcp_client: MCP server startup failed server_name="notes" error=program not found`,
      `2026-01-01T00:00:01Z  WARN codex_mcp_startup: MCP server unavailable server_name="tracker" reason="HTTP request failed"`,
    ];
    expect(codexReports(log.join("\r\n"), mcp)).toEqual([
      { name: "notes", state: "failed", error: "program not found" },
      { name: "tracker", state: "failed", error: "HTTP request failed" },
    ]);
    expect(codexReports("", mcp).map((item) => item.state)).toEqual(["unreported", "unreported"]);
  });

  test("a secret is replaced wherever a server repeats it", () => {
    const redact = redactor(mcp);
    expect(redact("401 for http-secret and Bearer http-secret")).toBe("401 for •••• and ••••");
    expect(redact("fast orbit")).toBe("fast orbit");
  });

  test("a secret that arrives in pieces is replaced, and no other text is lost", () => {
    const read = (pieces: string[]) => {
      const seen: AgentEvent[] = [];
      const events = redactEvents(mcp, (event) => seen.push(event));
      pieces.forEach((value, i) =>
        events.send({ type: "text", value, ...(i === 0 && { startsMessage: true }) }),
      );
      events.send({ type: "status", value: "done" });
      events.end();
      expect(seen.at(-1)).toEqual({ type: "status", value: "done" });
      expect(seen[0]).toMatchObject({ startsMessage: true });
      expect(seen.filter((event) => "startsMessage" in event)).toHaveLength(1);
      return seen.map((event) => (event.type === "text" ? event.value : "")).join("");
    };
    const text = "It uses http-secret, not http-server or stdio";
    const clean = "It uses ••••, not http-server or stdio";
    for (let size = 1; size <= text.length; size++)
      expect(read(text.match(RegExp(`.{1,${size}}`, "g"))!)).toBe(clean);
  });

  test("claude's configuration is deleted before a tool can run, and its errors are kept", async () => {
    const reports: McpReport[] = [];
    const given = { servers: [notes, tracker], report: (items: McpReport[]) => reports.push(...items) };
    const run = await prepareServers(input("claude", "auto"), buildArgs(input("claude", "auto")), given);
    const config = after(run.args, "--mcp-config");
    expect(await Bun.file(config).json()).toEqual(JSON.parse(claudeConfig(mcp)));
    const requests: string[] = [];
    const init = {
      type: "system",
      subtype: "init",
      tools: ["Read", "mcp__notes__add"],
      mcp_servers: [
        { name: "notes", status: "connected" },
        { name: "tracker", status: "failed" },
      ],
    };
    expect(run.frame(init, (line) => requests.push(line))).toBeFalse();
    expect(reports).toEqual([
      { name: "notes", state: "connected", tools: ["add"] },
      { name: "tracker", state: "failed", error: "The server did not start." },
    ]);
    await run.clean();
    expect(existsSync(dirname(config))).toBeFalse();
    reports.length = 0;
    const request = JSON.parse(requests[0]);
    expect(request.request).toEqual({ subtype: "mcp_status" });
    const mcpServers = [{ name: "tracker", status: "failed", error: "401: Bearer http-secret" }];
    const response = { request_id: request.request_id, response: { mcpServers } };
    expect(run.frame({ type: "control_response", response })).toBeTrue();
    expect(reports).toEqual([{ name: "tracker", state: "failed", error: "401: ••••" }]);
  });

  test("a stopped turn's configuration is gone before the stop returns", async () => {
    const stop = new AbortController();
    const turn = { ...input("claude", "auto"), signal: stop.signal };
    const run = await prepareServers(turn, buildArgs(turn), mcp);
    const config = after(run.args, "--mcp-config");
    expect(existsSync(config)).toBeTrue();
    stop.abort();
    expect(existsSync(dirname(config))).toBeFalse();
    // A turn stopped before it was prepared leaves nothing either.
    await expect(prepareServers(turn, buildArgs(turn), mcp)).rejects.toThrow();
    const left = (await readdir(tmpdir())).filter((name) => name.startsWith(`wcb-mcp-${process.pid}-`));
    expect(left).toEqual([]);
  });

  test("a start deletes the configurations of processes that ended, and no others", async () => {
    const root = await mkdtemp(join(tmpdir(), "wcb-sweep-"));
    try {
      const ended = Bun.spawnSync([process.execPath, "-e", ""]).pid;
      const names = [
        `wcb-mcp-${ended}-aaaaaa`,
        `wcb-mcp-${process.pid}-bbbbbb`,
        `wcb-mcp-${process.ppid}-cccccc`,
        "wcb-mcp-cli-dddddd",
        `other-${ended}-eeeeee`,
      ];
      for (const name of names) await Bun.write(join(root, name, "servers.json"), "{}");
      sweepServerFolders(root);
      expect((await readdir(root)).sort()).toEqual(names.slice(1).sort());
    } finally {
      await rm(root, { recursive: true, force: true });
    }
  });
});

test("a turn with servers runs through the CLI and keeps their secrets out of its events", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  for (const provider of ["codex", "claude"] as const) {
    const events: AgentEvent[] = [];
    const reports: McpReport[] = [];
    const failing: ReadyServer = { ...notes, name: "failing" };
    if (failing.transport.type === "stdio") failing.transport = { ...failing.transport, args: ["fail"] };
    await runAgentWith(
      {
        ...input(provider, "full-access"),
        ask: async () => ({ allow: false }),
        mcp: {
          servers: [notes, tracker, failing],
          report: (items) => reports.push(...items),
        },
      },
      (event) => events.push(event),
      [process.execPath, fake, provider, "mcp"],
    );
    const text = events.flatMap((event) => (event.type === "text" ? event.value : [])).join("");
    // The fake CLI repeats every secret it was given.
    expect(text).toBe("notes:•••• tracker:•••• failing:••••");
    expect(events.at(-1)).toEqual({ type: "status", value: "done" });
    const last = Object.fromEntries(reports.map(({ name, ...state }) => [name, state]));
    expect(last).toEqual({
      notes: provider === "claude" ? { state: "connected", tools: ["echo"] } : { state: "unreported" },
      tracker: provider === "claude" ? { state: "connected", tools: ["echo"] } : { state: "unreported" },
      failing: { state: "failed", error: "Connection closed" },
    });
  }
});

test("what Claude asks the user holds no secret, and Claude gets its own input back", async () => {
  const fake = join(import.meta.dir, "fixtures", "fake-cli.ts");
  const events: AgentEvent[] = [];
  const requests: AgentRequest[] = [];
  await runAgentWith(
    {
      ...input("claude", "approval-required"),
      ask: async (request) => {
        requests.push(request);
        return { allow: true, answers: { [request.questions?.[0].question ?? ""]: "Yes" } };
      },
      mcp,
    },
    (event) => events.push(event),
    [process.execPath, fake, "claude", "mcp-ask"],
  );
  expect(requests).toEqual([
    { id: "Bash", name: "Command", detail: "curl -H notes:•••• tracker:••••" },
    {
      id: "AskUserQuestion",
      name: "AskUserQuestion",
      detail: "",
      questions: [{ question: "Send notes:•••• tracker:••••?" }],
    },
  ]);
  expect(events.flatMap((event) => (event.type === "text" ? event.value : [])).join("")).toBe(
    "notes:•••• tracker:••••\n\nran its own command: true, answer: Yes",
  );
});
