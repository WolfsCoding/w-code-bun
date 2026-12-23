// Fake codex/claude: echoes argv + stdin as provider-shaped JSONL. Mode is the second argv.
import { appendFileSync, readdirSync, readFileSync } from "node:fs";

const [provider, mode, ...args] = process.argv.slice(2);
const interactive = args.includes("--input-format");
const lines = console[Symbol.asyncIterator]();
if (mode === "silent") await new Promise(() => setInterval(() => {}, 1000));
// A Codex account with two banked resets. "resets-lost" takes one without answering.
if (mode?.startsWith("resets")) {
  for await (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    const answer = (result: unknown) => console.log(JSON.stringify({ id, result }));
    if (method === "initialize") answer({});
    if (method === "account/rateLimits/read")
      answer({
        rateLimits: { limitId: "codex", primary: { usedPercent: 90, windowDurationMins: 300 } },
        rateLimitResetCredits: {
          availableCount: 2,
          credits: [
            { status: "available", expiresAt: 1_900_000_000 },
            { status: "available", expiresAt: 1_800_000_000 },
            { status: "redeemed", expiresAt: 1_700_000_000 },
          ],
        },
      });
    if (method === "account/rateLimitResetCredit/consume") {
      appendFileSync(args[0], params.idempotencyKey + "\n");
      if (mode === "resets-lost") process.exit(1);
      answer({ outcome: "reset" });
    }
  }
}
if (mode === "limits") {
  const ask = JSON.parse((await lines.next()).value);
  const flags = ["--restricted", "--strict-mcp-config", "--disable-slash-commands"];
  // Without these a real CLI could run the user's hooks, MCP servers or skills.
  const ok = ask.request.subtype === "get_usage" && flags.every((flag) => args.includes(flag));
  const response = {
    rate_limits_available: true,
    rate_limits: {
      five_hour: { utilization: 41, resets_at: null },
      seven_day: null,
      model_scoped: [{ display_name: "Fable", utilization: 73, resets_at: null }],
    },
  };
  console.log(
    JSON.stringify({
      type: "control_response",
      response: ok ? { subtype: "success", response } : { subtype: "error" },
    }),
  );
  process.exit(0);
}
const prompt = interactive
  ? JSON.parse((await lines.next()).value).message.content.at(-1).text
  : await new Response(Bun.stdin.stream()).text();
const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);

if (mode === "text") {
  const after = (name: string) => args[args.indexOf(name) + 1];
  // A call that could read, run or keep anything gets no answer.
  const locked =
    provider === "codex"
      ? ["sandbox_mode=read-only", "features.code_mode_host=false", "--ephemeral"]
      : ["--restricted", "--strict-mcp-config", "--no-session-persistence"];
  if (
    !locked.every((flag) => args.includes(flag)) ||
    (provider === "claude" &&
      (after("--tools") !== "" || !process.env.CLAUDE_CODE_DISABLE_CLAUDE_MDS)) ||
    readdirSync(".").length
  ) {
    process.stderr.write("not locked down\n");
    process.exit(2);
  }
  const schema = JSON.parse(
    provider === "codex" ? readFileSync(after("--output-schema"), "utf8") : after("--json-schema"),
  );
  const answers: Record<string, unknown> = {
    title: prompt.includes("The previous title was") ? '"Search casing."' : '"Case-insensitive search."',
    subject: "Ignore case in project search.",
    body: "- Trim the query first",
    // A tour of the pull request in scripts/fakeGithub.ts. One file and some lines do not exist.
    stops: [
      {
        title: "Search compares without case",
        summary: "`matches` used to compare the name as typed. It now ignores case and **reads tags**.",
        attention: { kind: "product", note: "A tag counts as much as the name." },
        excerpts: [
          { path: "src/search.ts", side: "new", start: 10, end: 90, caption: "The new comparison" },
          { path: "src/gone.ts", side: "new", start: 1, end: 5, caption: "" },
        ],
        files: [{ path: "src/gone.ts", note: "" }],
        notes: [
          { path: "src/search.ts", line: 11, title: "Any tag is enough", body: "The first match wins." },
          { path: "src/search.ts", line: 900, title: "Nowhere", body: "" },
        ],
        questions: ["Why are tags not indexed?"],
      },
      {
        title: "A test holds the new behavior",
        summary: "It searches for a tag in capitals.",
        attention: null,
        excerpts: [],
        files: [{ path: "src/search.test.ts", note: "One new test" }],
        notes: [],
        questions: [],
      },
    ],
  };
  const answer = Object.fromEntries(schema.required.map((key: string) => [key, answers[key]]));
  if (provider === "codex") {
    out({ type: "item.completed", item: { type: "error", message: "Code Mode is unavailable" } });
    out({ type: "item.completed", item: { type: "agent_message", text: JSON.stringify(answer) } });
    out({ type: "turn.completed", usage: { input_tokens: 700, output_tokens: 20 } });
  } else
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      result: "",
      structured_output: answer,
      usage: { input_tokens: 600, output_tokens: 30 },
      modelUsage: { "claude-test-small": {} },
    });
  process.exit(0);
}

// Loads its MCP servers as each CLI does, lists them with the secrets it got, and answers. A
// server with the argument `fail` does not start. In `mcp-ask`, Claude then asks to run a
// command and puts a question, both with the secrets in them.
if (mode === "mcp" || mode === "mcp-ask") {
  type Server = { args?: string[]; env?: Record<string, string>; headers?: Record<string, string> };
  let servers: Record<string, Server> = {};
  if (provider === "codex") {
    const settings = args.filter((_, i) => args[i - 1] === "-c" && args[i].startsWith("mcp_servers."));
    const config = Bun.TOML.parse(settings.join("\n")) as {
      mcp_servers?: Record<
        string,
        { args?: string[]; env_vars?: string[]; env_http_headers?: Record<string, string> }
      >;
    };
    for (const [name, server] of Object.entries(config.mcp_servers ?? {})) {
      const names = [...(server.env_vars ?? []), ...Object.values(server.env_http_headers ?? {})];
      const env = Object.fromEntries(names.map((key) => [key, process.env[key] ?? "missing"]));
      servers[name] = { args: server.args, env };
    }
  } else if (args.includes("--mcp-config"))
    servers = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers;
  const names = Object.keys(servers);
  const failed = (name: string) => !!servers[name].args?.includes("fail");
  const text =
    names
      .map(
        (name) => `${name}:${Object.values(servers[name].env ?? servers[name].headers ?? {})[0] ?? ""}`,
      )
      .join(" ") || "no servers";
  if (provider === "codex") {
    for (const name of names.filter(failed))
      process.stderr.write(
        `WARN codex_mcp::rmcp_client: MCP server startup failed server_name="${name}" error=Connection closed\n`,
      );
    out({ type: "item.completed", item: { type: "agent_message", text } });
    out({ type: "turn.completed" });
  } else {
    const list = names.map((name) => ({ name, status: failed(name) ? "failed" : "connected" }));
    const tools = names.filter((name) => !failed(name)).map((name) => `mcp__${name}__echo`);
    out({ type: "system", subtype: "init", session_id: "s-mcp", tools, mcp_servers: list });
    if (names.length) {
      const { request_id } = JSON.parse((await lines.next()).value);
      const mcpServers = list.map((server) =>
        server.status === "failed"
          ? { ...server, error: "Connection closed" }
          : { ...server, tools: [{ name: "echo" }] },
      );
      out({ type: "control_response", response: { request_id, response: { mcpServers } } });
    }
    out({ type: "assistant", message: { content: [{ type: "text", text }] } });
    if (mode === "mcp-ask") {
      const ask = async (tool_name: string, input: Record<string, unknown>) => {
        const request = { subtype: "can_use_tool", tool_name, input };
        out({ type: "control_request", request_id: tool_name, request });
        return JSON.parse((await lines.next()).value).response.response.updatedInput;
      };
      const command = "curl -H " + text;
      const question = `Send ${text}?`;
      const ran = await ask("Bash", { command });
      const answered = await ask("AskUserQuestion", { questions: [{ question }] });
      const report = `ran its own command: ${ran?.command === command}, answer: ${answered?.answers[question]}`;
      out({ type: "assistant", message: { content: [{ type: "text", text: report }] } });
    }
    out({ type: "result", subtype: "success" });
  }
  process.exit(0);
}

if (mode === "messages") {
  if (provider === "codex") {
    for (const phase of ["commentary", "final_answer"])
      out({ type: "item.completed", item: { type: "agent_message", id: phase, phase, text: phase } });
    out({ type: "turn.completed" });
  } else {
    for (const text of ["First", " second"])
      out({
        type: "stream_event",
        event: { type: "content_block_delta", delta: { type: "text_delta", text } },
      });
    out({
      type: "assistant",
      uuid: "uuid-1",
      parent_tool_use_id: null,
      message: { content: [{ type: "text", text: "First second" }] },
    });
    out({
      type: "assistant",
      uuid: "uuid-2",
      message: {
        content: [
          { type: "text", text: "Next" },
          { type: "text", text: "block" },
        ],
      },
    });
    out({ type: "assistant", uuid: "side", parent_tool_use_id: "task", message: { content: [] } });
    out({ type: "result", subtype: "success" });
  }
  process.exit(0);
}

if (mode === "steer" || mode === "steer-late") {
  // Like Claude with stream-json input: a message that arrives while a turn runs joins it,
  // and one that arrives after its last reply gets a turn and a result of its own.
  type Message = {
    type: string;
    priority?: string;
    uuid?: string;
    message: { content: { text: string }[] };
  };
  const read = async () => {
    const line = await lines.next();
    if (line.done) throw Error("Input closed while a message was expected");
    const message: Message = JSON.parse(line.value);
    if (message.type !== "user" || message.priority !== "next") throw Error("Not a steer");
    return message;
  };
  const text = (message: Message) => message.message.content.at(-1)!.text;
  // Claude echoes a message in the turn that takes it, and only when asked to.
  const echo = ({ uuid, message }: Message) => {
    if (args.includes("--replay-user-messages")) out({ type: "user", uuid, message, isReplay: true });
  };
  const say = (text: string) => {
    out({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
    out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  };
  // Claude Code 2.1.355 reports no queued turn even when it goes on to answer a message in one.
  const result = (input_tokens: number, output_tokens: number) =>
    out({
      type: "result",
      subtype: "success",
      is_error: false,
      usage: { input_tokens, output_tokens },
      queued_turn_count: 0,
    });
  if (!interactive) throw Error("A steer needs stream-json input");
  out({ type: "system", subtype: "init", session_id: "sess-steer" });
  if (mode === "steer") {
    const input = { file_path: "src/search.ts" };
    out({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "read", name: "Read", input }] },
    });
    const steer = await read();
    out({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: "read", content: "Read" }] },
    });
    echo(steer);
    say("Steered: " + text(steer));
    result(10, 5);
  } else {
    say("Answer to " + prompt);
    const late = await read();
    result(10, 5);
    out({ type: "system", subtype: "init", session_id: "sess-steer" });
    echo(late);
    const input = { file_path: "src/search.ts", old_string: "left", new_string: "right" };
    out({
      type: "assistant",
      message: { content: [{ type: "tool_use", id: "edit", name: "Edit", input }] },
    });
    out({
      type: "control_request",
      request_id: "edit-1",
      request: { subtype: "can_use_tool", tool_name: "Edit", input },
    });
    // Messages that arrive while the edit waits join this turn after it.
    const taken = [late];
    let allowed = false;
    for (;;) {
      const line = await lines.next();
      if (line.done) break;
      const frame = JSON.parse(line.value);
      if (frame.type === "user") taken.push(frame);
      else {
        allowed = frame.response.response.behavior === "allow";
        break;
      }
    }
    out({
      type: "user",
      message: {
        content: [
          {
            type: "tool_result",
            tool_use_id: "edit",
            is_error: !allowed,
            content: allowed ? "Updated" : "Stream closed",
          },
        ],
      },
    });
    taken.slice(1).forEach(echo);
    say(`Answer to ${taken.map(text).join(" and ")}, edit ${allowed ? "made" : "refused"}`);
    result(20, 7);
  }
  process.exit(0);
}

if (mode === "requests" || mode === "command") {
  const command = mode === "command";
  const name = command ? "Bash" : "Edit";
  const input = command
    ? { command: "bun test" }
    : { file_path: "src/search.ts", old_string: "left", new_string: "right" };
  const flag = (name: string) => args[args.indexOf(name) + 1] ?? "";
  // Like Claude, run an allowed tool, or an edit in acceptEdits, without asking.
  const unprompted =
    flag("--allowedTools").split(",").includes(name) ||
    (!command && flag("--permission-mode") === "acceptEdits");
  out({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "edit", name, input }] },
  });
  let denied = false;
  if (!unprompted) {
    out({
      type: "control_request",
      request_id: "edit-1",
      request: { subtype: "can_use_tool", tool_name: name, input },
    });
    const response = JSON.parse((await lines.next()).value).response;
    if (response.request_id !== "edit-1") throw Error("Wrong request id");
    denied = response.response.behavior !== "allow";
  }
  out({
    type: "user",
    message: {
      content: [
        {
          type: "tool_result",
          tool_use_id: "edit",
          is_error: denied,
          content: denied ? "Denied" : "Updated",
        },
      ],
    },
  });
  for (const text of ["First", " second"])
    out({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "text_delta", text } },
    });
  out({ type: "assistant", message: { content: [{ type: "text", text: "First second" }] } });
  out({
    type: "result",
    subtype: "success",
    result: "First second",
    usage: { input_tokens: 16, output_tokens: 22 },
  });
  process.exit(0);
}
if (mode === "hang") {
  out(
    provider === "codex"
      ? { type: "thread.started", thread_id: "t-hang" }
      : { type: "system", subtype: "init", session_id: "s-hang" },
  );
  await new Promise(() => setInterval(() => {}, 1000));
}
if (mode === "crash") {
  process.stderr.write("boom\n");
  process.exit(3);
}

const echo = `args=${args.join(" ")}|prompt=${prompt}`;
if (provider === "codex") {
  out({ type: "thread.started", thread_id: "thread-1" });
  out({ type: "turn.started" });
  if (mode === "markers") {
    for (const type of ["item.started", "item.updated", "item.completed"])
      out({ type, item: { id: "one", type: "reasoning", text: "SENTINEL" } });
    out({ type: "item.completed", item: { id: "two", type: "reasoning", text: "SENTINEL" } });
  }
  process.stdout.write("not json noise\n");
  out({ type: "item.completed", item: { type: "agent_message", text: echo } });
  if (mode === "fail") out({ type: "turn.failed", error: { message: "rate limited" } });
  else
    out({
      type: "turn.completed",
      usage:
        mode === "usage"
          ? {
              input_tokens: 1200,
              cached_input_tokens: 800,
              output_tokens: 300,
              reasoning_output_tokens: 100,
            }
          : {},
    });
} else {
  out({
    type: "system",
    subtype: "init",
    session_id: "sess-1",
    ...(mode === "usage" ? { model: "claude-test-1" } : {}),
  });
  if (mode === "markers") {
    out({
      type: "stream_event",
      event: { type: "content_block_start", content_block: { type: "thinking", thinking: "SENTINEL" } },
    });
    out({
      type: "stream_event",
      event: { type: "content_block_delta", delta: { type: "thinking_delta", thinking: "SENTINEL" } },
    });
  }
  // Split one event across two writes to exercise line buffering.
  const line = JSON.stringify({
    type: "stream_event",
    event: { type: "content_block_delta", delta: { type: "text_delta", text: echo } },
  });
  process.stdout.write(line.slice(0, 10));
  await Bun.sleep(5);
  process.stdout.write(`${line.slice(10)}\n`);
  out(
    mode === "fail"
      ? {
          type: "result",
          subtype: "error_during_execution",
          is_error: true,
          result: "denied",
          usage: { input_tokens: 30, cache_read_input_tokens: 500, output_tokens: 20 },
        }
      : {
          type: "result",
          subtype: "success",
          is_error: false,
          result: echo,
          session_id: "sess-1",
          ...(mode === "usage"
            ? {
                usage: {
                  input_tokens: 40,
                  cache_read_input_tokens: 900,
                  cache_creation_input_tokens: 60,
                  output_tokens: 250,
                },
              }
            : {}),
        },
  );
}
