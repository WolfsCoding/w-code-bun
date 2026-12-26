// Fake codex/claude: echoes argv + stdin as provider-shaped JSONL. Mode is the second argv.
// A Codex turn runs through its app server, which is in fake-codex.ts, and other agents speak ACP.
import {
  appendFileSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  writeFileSync,
} from "node:fs";
import { join } from "node:path";
import { fakeAcp } from "./fake-acp";
import { fakeAntigravityUsage } from "./fake-antigravity-usage";
import { fakeCodex } from "./fake-codex";
import { answerControl } from "./fake-options";
import { fakeSetup } from "./fake-setup";

const [provider, mode, ...args] = process.argv.slice(2);
const interactive = args.includes("--input-format");
const lines = console[Symbol.asyncIterator]();
if (mode === "silent") await new Promise(() => setInterval(() => {}, 1000));
if (provider === "antigravity" && args[0] === "usage") fakeAntigravityUsage(mode);
if (mode === "account" && (await fakeSetup(provider, args, lines))) process.exit(0);
// A Codex account with two banked resets. "resets-lost" takes one without answering.
if (mode?.startsWith("resets")) {
  for await (const line of lines) {
    const { id, method, params } = JSON.parse(line);
    const answer = (result: unknown) => console.log(JSON.stringify({ id, result }));
    if (method === "initialize") answer({});
    if (method === "account/read")
      answer({ account: { type: "chatgpt", email: "Person1@example.com", planType: "pro" } });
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
if (args.includes("app-server")) {
  await fakeCodex(mode, args, lines);
  process.exit(0);
}
if (args.includes("acp") || (provider === "grok" && args.includes("stdio"))) {
  await fakeAcp(provider, mode, lines);
  process.exit(0);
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
if (mode === "commands") {
  const { request } = JSON.parse((await lines.next()).value);
  // Without these, listing commands could start the user's hooks or MCP servers.
  const ok = args.includes("--strict-mcp-config") && request.managedSettings?.disableAllHooks;
  const commands = [
    { name: "tidy", description: "Tidy the code (user)", argumentHint: "[files]", source: "user" },
    { name: "compact", description: "Free up context", argumentHint: "<instructions>", builtin: true },
    { name: "clear", description: "Start a new session", argumentHint: "", builtin: true },
    { name: "goal", description: "Set a goal", argumentHint: "", builtin: true },
    { name: "__internal", description: "Not for people", argumentHint: "", builtin: true },
  ];
  console.log(
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id: "x", response: { commands: ok ? commands : [] } },
    }),
  );
  process.exit(0);
}
// The first message. What the client sends to set Claude up comes before it.
const settings: Record<string, unknown> = {};
async function firstMessage() {
  for (;;) {
    const line = await lines.next();
    if (line.done || !line.value) process.exit(0);
    const frame = JSON.parse(line.value);
    if (mode === "options" && frame.type === "control_request") answerControl(frame, settings);
    if (frame.type === "user") return frame.message.content.at(-1).text;
    if (mode === "account") aboutAccount(frame);
  }
}
/** What a sign-in decides: its models and how much of its allowance is used. */
function aboutAccount({ request_id, request }: { request_id: string; request: { subtype: string } }) {
  const added = !!process.env.GATEWAY_KEY;
  const model = added ? "Work Model" : "Home Model";
  const answers: Record<string, unknown> = {
    models: { models: [{ value: model.toLowerCase().replace(" ", "-"), displayName: model }] },
    usage: {
      rate_limits_available: true,
      rate_limits: { five_hour: { utilization: added ? 80 : 10, resets_at: null } },
    },
  };
  const response = answers[request_id];
  if (!response) return;
  console.log(
    JSON.stringify({
      type: "control_response",
      response: { subtype: "success", request_id, response },
    }),
  );
  process.exit(0);
}
const prompt = interactive ? await firstMessage() : await new Response(Bun.stdin.stream()).text();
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
    branch: "Feat/ignore case",
    subject: "Ignore case in project search.",
    body: "- Trim the query first",
    // A tour of the pull request in packages/testing/src/fakeGithub.ts. One file and some lines do not exist.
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

// Loads its MCP servers as Claude does, lists them with the secrets it got, and answers. A
// server with the argument `fail` does not start. In `mcp-ask`, Claude then asks to run a
// command and puts a question, both with the secrets in them.
if (mode === "mcp" || mode === "mcp-ask") {
  type Server = { args?: string[]; env?: Record<string, string>; headers?: Record<string, string> };
  let servers: Record<string, Server> = {};
  if (args.includes("--mcp-config"))
    servers = JSON.parse(readFileSync(args[args.indexOf("--mcp-config") + 1], "utf8")).mcpServers;
  const names = Object.keys(servers);
  const failed = (name: string) => !!servers[name].args?.includes("fail");
  const text =
    names
      .map(
        (name) => `${name}:${Object.values(servers[name].env ?? servers[name].headers ?? {})[0] ?? ""}`,
      )
      .join(" ") || "no servers";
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
  process.exit(0);
}

// Tells how the account started it, the secret included.
if (mode === "account" || mode === "account-fail") {
  const { CLAUDE_CONFIG_DIR, GATEWAY, GATEWAY_KEY } = process.env;
  if (mode === "account-fail" || prompt.endsWith("Fail this once")) {
    process.stderr.write(`The gateway refused ${GATEWAY_KEY}\n`);
    process.exit(4);
  }
  const text = `home ${CLAUDE_CONFIG_DIR}, gateway ${GATEWAY}, key ${GATEWAY_KEY}, ${args.join(" ")}`;
  out({ type: "system", subtype: "init", session_id: "s-account" });
  if (prompt === "Take your time") await new Promise(() => setInterval(() => {}, 1000));
  out({ type: "assistant", message: { content: [{ type: "text", text }] } });
  out({ type: "result", subtype: "success" });
  process.exit(0);
}

if (mode === "messages") {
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
  process.exit(0);
}

// The frames of these three are taken from Claude Code 2.1.355.
const tokens = (input_tokens: number) => ({ input_tokens, output_tokens: 7 });
const say = (text: string, input_tokens: number) =>
  out({
    type: "assistant",
    uuid: crypto.randomUUID(),
    message: {
      model: "claude-test-1",
      usage: { ...tokens(input_tokens), cache_creation: { ephemeral_1h_input_tokens: 5 } },
      content: [{ type: "text", text }],
    },
  });
const finish = (input_tokens: number) =>
  out({
    type: "result",
    subtype: "success",
    is_error: false,
    usage: tokens(input_tokens),
    modelUsage: { "claude-test-1": { contextWindow: 200000 } },
  });
const system = (subtype: string, more: object) => out({ type: "system", subtype, ...more });
if (mode === "edit") {
  const input = { file_path: "/w/a.ts", old_string: "left", new_string: "right" };
  const result = (id: string, more: object) =>
    out({
      type: "user",
      message: { content: [{ type: "tool_result", tool_use_id: id, content: "Done", ...more }] },
      tool_use_result: {
        filePath: "/w/a.ts",
        structuredPatch: [
          { oldStart: 7, oldLines: 1, newStart: 7, newLines: 1, lines: ["-left", "+right"] },
        ],
      },
    });
  for (const id of ["done", "failed"]) {
    const content = [{ type: "tool_use", id, name: "Edit", input }];
    out({ type: "assistant", uuid: "uuid-" + id, message: { content } });
    result(id, id === "failed" ? { is_error: true } : {});
  }
  finish(0);
  process.exit(0);
}
if (mode === "agents") {
  const init = () => system("init", { session_id: "s-agents", model: "claude-test-1" });
  const mine = { parent_tool_use_id: "spawn", agent_id: "agent-1" };
  const message = (content: object) => ({ message: { content: [content] } });
  const spawn = { description: "Look around", prompt: "Find the search code" };
  init();
  out({
    type: "assistant",
    ...message({ type: "tool_use", id: "spawn", name: "Agent", input: spawn }),
  });
  system("background_tasks_changed", { tasks: [{ task_id: "agent-1", task_type: "local_agent" }] });
  system("task_started", {
    task_id: "agent-1",
    tool_use_id: "spawn",
    task_type: "local_agent",
    subagent_type: "Explore",
    is_backgrounded: true,
    ...spawn,
  });
  out({
    type: "user",
    ...message({ type: "tool_result", tool_use_id: "spawn", content: "Internal note" }),
  });
  say("Explore is looking", 1000);
  finish(1000);
  const look = { type: "tool_use", id: "look", name: "Bash", input: { command: "ls" } };
  out({ type: "assistant", ...mine, ...message(look) });
  out({
    type: "user",
    ...mine,
    ...message({ type: "tool_result", tool_use_id: "look", content: "src" }),
  });
  out({ type: "assistant", ...mine, ...message({ type: "text", text: "Found it" }) });
  system("task_notification", { task_id: "agent-1", status: "completed", summary: "Found it" });
  system("background_tasks_changed", { tasks: [] });
  init();
  say("Explore found it", 1200);
  finish(1200);
  // Like Claude, stay until the client ends the input.
  while (!(await lines.next()).done);
  process.exit(0);
}
if (mode === "loose") {
  system("init", { session_id: "sess-1", permissionMode: args[args.indexOf("--model") + 1] });
  say("Working", 10);
  finish(10);
  process.exit(0);
}
if (mode === "compact") {
  system("status", { status: "compacting" });
  system("init", { session_id: "sess-1", model: "claude-test-1" });
  system("compact_boundary", { compact_metadata: { trigger: "manual", post_tokens: 2600 } });
  finish(0);
  process.exit(0);
}
if (mode === "tasks") {
  // Keeps the list in files, and tells of each change only that it happened.
  const folder = join(process.env.CLAUDE_CONFIG_DIR!, "tasks/s-tasks");
  mkdirSync(folder, { recursive: true });
  const save = (id: number, subject: string, status: string, more = {}) =>
    writeFileSync(join(folder, id + ".json"), JSON.stringify({ id, subject, status, ...more }));
  const call = (id: string, name: string, input: object) => {
    out({ type: "assistant", message: { content: [{ type: "tool_use", id, name, input }] } });
    const answer = { type: "tool_result", tool_use_id: id, content: "Done" };
    out({ type: "user", message: { content: [answer] } });
  };
  // Left by an earlier turn of the session.
  save(10, "Write the test", "pending");
  save(2, "Read the code", "in_progress");
  save(3, "A note to itself", "pending", { metadata: { _internal: true } });
  system("init", { session_id: "s-tasks", model: "claude-test-1" });
  // The fake goes on once the client has read the list.
  while (!existsSync(join(folder, "../go"))) await Bun.sleep(20);
  save(2, "Read the code", "completed");
  save(10, "Write the test", "in_progress");
  call("update", "TaskUpdate", { taskId: "2", status: "completed" });
  call("look", "TaskGet", { taskId: "2" });
  finish(10);
  while (!(await lines.next()).done);
  process.exit(0);
}
if (mode === "todos") {
  // How older versions tell the whole list.
  const todos = [
    { content: "Read the code", activeForm: "Reading", status: "completed" },
    { content: "Write the test", activeForm: "Writing", status: "in_progress" },
  ];
  const content = [{ type: "tool_use", id: "todo", name: "TodoWrite", input: { todos } }];
  system("init", { session_id: "s-todos", model: "claude-test-1" });
  out({ type: "assistant", message: { content } });
  finish(10);
  process.exit(0);
}
if (mode === "output") {
  // Prints into the file Claude Code would use, and ends once `go` lies beside it.
  const base = process.env.CLAUDE_CODE_TMPDIR!;
  const uid = process.getuid?.();
  const folder = join(base, uid === undefined ? "claude" : "claude-" + uid, "project/s-output/tasks");
  mkdirSync(folder, { recursive: true });
  const line = "\u001b[32mone\u001b[0m\n";
  appendFileSync(join(folder, "b1.output"), line);
  const input = { command: "bun test" };
  const task = { task_id: "b1", tool_use_id: "work", session_id: "s-output" };
  system("init", { session_id: "s-output", model: "claude-test-1" });
  out({
    type: "assistant",
    message: { content: [{ type: "tool_use", id: "work", name: "Bash", input }] },
  });
  system("task_started", { ...task, task_type: "local_bash", is_backgrounded: false });
  while (!existsSync(join(base, "go"))) await Bun.sleep(20);
  system("task_notification", { ...task, status: "completed" });
  out({
    type: "user",
    message: { content: [{ type: "tool_result", tool_use_id: "work", content: "Too large" }] },
    tool_use_result: { stdout: line + "more\n".repeat(4000), stderr: "" },
  });
  finish(10);
  process.exit(0);
}
if (mode === "workflow") {
  // Claude rests while the workflow runs, and reads its report in a second turn.
  const init = () => system("init", { session_id: "s-workflow", model: "claude-test-1" });
  init();
  system("background_tasks_changed", { tasks: [{ task_id: "w1", task_type: "local_workflow" }] });
  system("task_started", { task_id: "w1", task_type: "local_workflow", description: "A demo" });
  say("The workflow runs", 1000);
  finish(1000);
  // The end of the input ends Claude, and its workflows with it.
  void lines.next().then(() => process.exit(0));
  await Bun.sleep(200);
  system("task_notification", { task_id: "w1", status: "completed" });
  system("background_tasks_changed", { tasks: [] });
  init();
  say("The workflow found it", 1200);
  finish(1200);
  await new Promise(() => {});
}
if (mode === "limit") {
  system("init", { session_id: "sess-1", model: "claude-test-1" });
  out({
    type: "rate_limit_event",
    rate_limit_info: { status: "rejected", rateLimitType: "five_hour", resetsAt: 1_900_000_000 },
  });
  out({ type: "result", subtype: "success", is_error: true, result: "You've hit your session limit" });
  process.exit(1);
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
  const read = async (): Promise<Message> => {
    const line = await lines.next();
    if (line.done) throw Error("Input closed while a message was expected");
    const message: Message = JSON.parse(line.value);
    // The app asks how its MCP servers are doing.
    if (message.type === "control_request") return read();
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
      else if (frame.type !== "control_request") {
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
  // Like Claude, let everything through in bypassPermissions, and edits in acceptEdits.
  const unprompted =
    flag("--permission-mode") === "bypassPermissions" ||
    (!command && flag("--permission-mode") === "acceptEdits");
  out({ type: "system", subtype: "init", session_id: "sess-1" });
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
    let frame = JSON.parse((await lines.next()).value);
    // The app asks how its MCP servers are doing.
    while (frame.type === "control_request") frame = JSON.parse((await lines.next()).value);
    const { response } = frame;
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
if (mode === "retry" || mode === "fallback") {
  system("init", { session_id: "s-retry" });
  const stream = (event: object) => out({ type: "stream_event", event });
  const attempt = (id: string, text: string) => {
    stream({ type: "message_start", message: { id } });
    stream({ type: "content_block_delta", delta: { type: "text_delta", text } });
  };
  attempt("one", "The answer");
  stream({ type: "message_stop" });
  if (mode === "retry") attempt("two", "The answer is 4.");
  const content = [{ type: "text", text: "The answer is 4." }];
  out({ type: "assistant", message: { id: "two", content } });
  out({ type: "result", subtype: "success", result: "The answer is 4." });
  process.exit(0);
}
if (mode === "hang") {
  system("init", { session_id: "s-hang" });
  await new Promise(() => setInterval(() => {}, 1000));
}
// Answers, and then stays as if something in it still ran.
if (mode === "lingers") {
  system("init", { session_id: "s-lingers" });
  out({ type: "result", subtype: "success", result: "Done." });
  await new Promise(() => setInterval(() => {}, 1000));
}
if (mode === "crash") {
  process.stderr.write("boom\n");
  process.exit(3);
}

// What is left of Codex here is `codex exec`, which fails like this.
if (provider === "codex") {
  out({ type: "turn.failed", error: { message: "rate limited" } });
  process.exit(0);
}

const given = Object.keys(settings).length ? `|settings=${JSON.stringify(settings)}` : "";
const echo = `args=${args.join(" ")}${given}|prompt=${prompt}`;
system("init", { session_id: "sess-1", ...(mode === "usage" ? { model: "claude-test-1" } : {}) });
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
