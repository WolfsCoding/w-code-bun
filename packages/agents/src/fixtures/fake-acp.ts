// A fake ACP agent: one session, no model. The prompt picks the script, and `mode` what is wrong
// with the agent. It keeps nothing on disk, so it takes every session ID for one of its own.
import { existsSync, rmSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

type Json = Record<string, any>;
// Where an agent of the fake registry keeps its sign-in.
const signInFile = () =>
  join(
    process.env[process.platform === "win32" ? "USERPROFILE" : "HOME"] ?? homedir(),
    "example-sign-in",
  );

const select = (id: string, category: string | undefined, values: string[], currentValue: string) => ({
  id,
  name: id[0].toUpperCase() + id.slice(1),
  ...(category && { category }),
  type: "select",
  currentValue,
  options: values.map((value) => ({ value, name: value[0].toUpperCase() + value.slice(1) })),
});
const optionsOf: Record<string, () => ReturnType<typeof select>[]> = {
  kiro: () => [select("autopilot", undefined, ["on", "off"], "on")],
  fx: () => [select("mode", "mode", ["ask", "code", "full-access"], "ask")],
  antigravity: () => [],
  grok: () => [],
  // OpenCode's modes are its agents, and the environment can add some.
  opencode() {
    const { agent } = JSON.parse(process.env.OPENCODE_CONFIG_CONTENT ?? "{}");
    return [
      select("model", "model", ["opencode/big-pickle", "anthropic/claude"], "opencode/big-pickle"),
      select("mode", "mode", ["build", "plan", ...Object.keys(agent ?? {})], "build"),
    ];
  },
  acp: () => [
    select("model", "model", ["small", "large"], "large"),
    select("effort", "thought_level", ["low", "high"], "low"),
  ],
};

const form = {
  mode: "form",
  message: "Before I start:",
  requestedSchema: {
    type: "object",
    properties: {
      store: {
        type: "string",
        title: "Store",
        description: "Where should the index live?",
        oneOf: [
          { const: "1", title: "SQLite", description: "One file" },
          { const: "2", title: "Memory" },
        ],
      },
      store_custom: { type: "string", description: "Type your own answer" },
      port: { type: "integer", description: "Which port?" },
      note: { type: "string", description: "Anything else?" },
    },
    required: ["port"],
  },
};

/** Calls a tool the way an agent does that starts its MCP servers itself. */
async function callTool({ command, args, env }: Json, name: string) {
  const extra = Object.fromEntries(env.map(({ name, value }: Json) => [name, value]));
  const child = Bun.spawn([command, ...args], {
    env: { ...process.env, ...extra },
    stdin: "pipe",
    stdout: "pipe",
  });
  const ask = (id: number, method: string, params: Json) =>
    child.stdin.write(JSON.stringify({ jsonrpc: "2.0", id, method, params }) + "\n");
  ask(1, "initialize", { protocolVersion: "2025-06-18", capabilities: {} });
  ask(2, "tools/call", { name, arguments: {} });
  await child.stdin.flush();
  let text = "";
  for await (const chunk of child.stdout) {
    text += new TextDecoder().decode(chunk);
    const answers = text
      .split("\n")
      .slice(0, -1)
      .map((line) => JSON.parse(line));
    const { result, error } = answers.find(({ id }) => id === 2) ?? {};
    if (!result && !error) continue;
    void child.stdin.end();
    await child.exited;
    return error ? "Error: " + error.message : result.content[0].text;
  }
  return "No answer";
}

export async function fakeAcp(provider: string, mode: string, lines: AsyncIterator<string>) {
  const out = (frame: Json) => process.stdout.write(JSON.stringify({ jsonrpc: "2.0", ...frame }) + "\n");
  const options: Json[] = mode === "no-mode" ? [] : optionsOf[provider]();
  if (mode === "options")
    options.push(select("style", "mode", ["build", "plan"], "build"), {
      id: "web",
      name: "Search the web",
      type: "boolean",
      currentValue: false,
    });
  let current = "accept-edits";
  let session = "session-1";
  let signedIn = false;
  let opened = "";
  let turns = 0;
  let servers: Json[] = [];
  let finish = (_: string) => {};
  let asked = 0;
  let asks = false;
  const answers = new Map<string, (result: Json) => void>();

  const update = (value: Json) =>
    out({ method: "session/update", params: { sessionId: session, update: value } });
  const say = (text: string, messageId = "message-1") =>
    update({ sessionUpdate: "agent_message_chunk", messageId, content: { type: "text", text } });
  function request(method: string, params: Json) {
    const id = "ask-" + ++asked;
    out({ id, method, params: { sessionId: session, ...params } });
    return new Promise<Json>((resolve) => answers.set(id, resolve));
  }
  // Grok has its mode from the command line, and tells the levels with each model.
  const grokMode = process.argv.includes("--always-approve")
    ? "always-approve"
    : process.argv[process.argv.indexOf("--permission-mode") + 1];
  const reasoningEfforts = ["high", "medium", "low"].map((value) => ({ value }));
  const models = {
    currentModelId: "grok-build",
    availableModels: [
      {
        ...{ modelId: "grok-build", name: "Grok Build" },
        _meta: { reasoningEfforts, totalContextTokens: 256000 },
      },
      { modelId: "grok-fast", name: "Grok Fast" },
    ],
  };
  let effort = "none";
  let promptId = "";
  const setup = () => ({
    ...(provider === "grok" && { models }),
    ...(options.length && { configOptions: options }),
    ...(provider === "antigravity" && {
      modes: { currentModeId: current, availableModes: [{ id: "default" }, { id: "accept-edits" }] },
    }),
  });
  /** One edit, which happens when the answer allows it. */
  async function edit(kinds: string[]) {
    const call = { toolCallId: "edit-1", title: "Edit search.ts", kind: "edit" };
    const content = [{ type: "diff", path: "src/search.ts", oldText: "left", newText: "right" }];
    update({ sessionUpdate: "tool_call", ...call, status: "pending", content });
    const { outcome } = await request("session/request_permission", {
      toolCall: { toolCallId: "edit-1" },
      options: kinds.map((kind) => ({ optionId: "id-" + kind, name: kind, kind })),
    });
    const allowed = outcome.optionId?.startsWith("id-allow") === true;
    update({
      sessionUpdate: "tool_call_update",
      toolCallId: "edit-1",
      status: allowed ? "completed" : "failed",
    });
    say(`\nAnswered ${outcome.optionId ?? outcome.outcome}.`, "message-2");
  }
  /** Two agents at work, told the way this agent tells it. */
  async function subagents() {
    const call = (value: Json) => update({ sessionUpdate: "tool_call", ...value });
    const changed = (value: Json) => update({ sessionUpdate: "tool_call_update", ...value });
    if (provider === "kiro") {
      const kiro = { agentSubtaskId: "sub-1", kind: "agent-subtask" };
      const start = { toolCallId: "call-1", title: "invoke_sub_agent", _meta: { kiro } };
      call({
        ...start,
        rawInput: { name: "reviewer", prompt: "Read the search code\nand say what is slow." },
      });
      const _meta = { kiro: { agentSubtaskId: "sub-1" } };
      call({
        toolCallId: "read-1",
        title: "Read",
        kind: "read",
        locations: [{ path: "search.ts" }],
        _meta,
      });
      changed({ toolCallId: "read-1", status: "completed", _meta });
      const content = { type: "text", text: "The index is read twice." };
      update({ sessionUpdate: "agent_message_chunk", content, _meta });
      changed({
        toolCallId: "call-1",
        status: "completed",
        rawOutput: "The index is read twice.",
        _meta: { kiro },
      });
    } else if (provider === "fx") {
      const task = "Read the search code";
      call({ toolCallId: "call-1", name: "subagent", rawInput: { request: { action: "run", task } } });
      const text = '{"ok":true,"result":"The index is read \\"twice';
      const content = [{ type: "content", content: { type: "text", text } }];
      changed({ toolCallId: "call-1", status: "completed", content });
    } else if (provider === "grok") {
      const child = "0b67aff3-22ad-4f8f-9196-c19de70d01a8";
      const rawInput = { prompt: "Read the search code", subagent_type: "explore" };
      call({ toolCallId: "call-1", title: "spawn_subagent", rawInput });
      const text = `Subagent started in background.\nsubagent_id: ${child}`;
      const content = [{ type: "content", content: { type: "text", text } }];
      changed({ toolCallId: "call-1", status: "completed", content });
      const read = { toolCallId: "read-1", title: "Read", kind: "read", status: "completed" };
      const update = { sessionUpdate: "tool_call", ...read, locations: [{ path: "search.ts" }] };
      out({ method: "session/update", params: { sessionId: child, update } });
      const ended = { child_session_id: child, status: "completed", output: "The index is read twice." };
      out({
        method: "_x.ai/session/update",
        params: { sessionId: session, update: { sessionUpdate: "subagent_finished", ...ended } },
      });
    } else if (provider === "opencode") {
      const task = { agent: "explore", description: "Read the search code", prompt: "Read it all" };
      const about = { childSessionId: "ses_child", parentSessionId: session, title: task.description };
      const child = (value: Json) =>
        out({ method: "opencode/session/child_update", params: { ...about, ...value } });
      call({ toolCallId: "call-1", name: "subagent", title: "subagent", rawInput: task });
      child({ type: "status", status: "created" });
      const metadata = { sessionID: "ses_child", status: "running" };
      changed({ toolCallId: "call-1", status: "completed", rawOutput: { metadata } });
      const read = { toolCallId: "read-1", title: "Read", kind: "read", status: "completed" };
      child({
        type: "update",
        update: { sessionUpdate: "tool_call", ...read, locations: [{ path: "search.ts" }] },
      });
      const content = { type: "text", text: "The index is read twice." };
      child({ type: "update", update: { sessionUpdate: "agent_message_chunk", content } });
      child({ type: "status", status: "completed" });
    } else {
      const other = "session-of-a-subagent";
      const child = (value: Json) =>
        out({ method: "session/update", params: { sessionId: other, update: value } });
      const about = { sessionUpdate: "subagent_update", sessionId: other };
      update({ ...about, title: "Read the search code", state: { state: "running" } });
      const read = { toolCallId: "read-1", title: "Read", kind: "read", status: "completed" };
      child({ sessionUpdate: "tool_call", ...read, locations: [{ path: "search.ts" }] });
      child({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "The index is " } });
      child({ sessionUpdate: "agent_message_chunk", content: { type: "text", text: "read twice." } });
      update({ ...about, state: { state: "idle", stopReason: "end_turn" } });
    }
  }
  async function prompt({ prompt }: Json): Promise<string> {
    const text: string = prompt.at(-1).text;
    turns++;
    if (text.includes("how many")) {
      say(`Turn ${turns} of process ${process.pid}.`);
      return "end_turn";
    }
    if (text.includes("wait")) {
      say("Waiting.");
      return new Promise((resolve) => (finish = resolve));
    }
    if (text.includes("leave the mode")) {
      const [option] = options;
      const other = option.options.find(({ value }: Json) => value !== option.currentValue)!.value;
      update({
        sessionUpdate: "config_option_update",
        configOptions: [{ ...option, currentValue: other }],
      });
      return new Promise(() => {});
    }
    if (text.includes("no answer")) {
      say("Only told.");
      const params = { sessionId: session, promptId, stopReason: "end_turn" };
      out({ method: "_x.ai/session/prompt_complete", params });
      return new Promise(() => {});
    }
    if (text.includes("list projects")) say(await callTool(servers[0], "list_projects"));
    else if (text.includes("subagent")) {
      await subagents();
      say("Both are back.");
    } else if (text.includes("only for good")) await edit(["allow_always", "reject_once"]);
    else if (text.includes("change")) await edit(["allow_always", "allow_once", "reject_once"]);
    else if (text.includes("plan it")) {
      const entries = [
        { content: "Read the code", priority: "high", status: "completed" },
        { content: "Write the test", priority: "medium", status: "in_progress" },
      ];
      update({ sessionUpdate: "plan", entries });
    } else if (text.includes("run it")) {
      const call = { toolCallId: "run-1", title: "Run", kind: "execute" };
      const print = (text: string, status = "in_progress") =>
        update({
          ...{ sessionUpdate: "tool_call_update", toolCallId: "run-1", status },
          content: [{ type: "content", content: { type: "text", text } }],
        });
      update({ sessionUpdate: "tool_call", ...call, status: "pending", rawInput: { command: "ls" } });
      print("one\n");
      print("one\ntwo\n");
      print("one\ntwo\nthree\n", "completed");
    } else if (text.includes("ask me")) {
      if (!asks) say("Nobody to ask.");
      else if (provider === "grok") {
        const questions = [
          { question: "Which store?", options: [{ label: "SQLite" }, { label: "Memory" }] },
          {
            question: "Which checks?",
            options: [{ label: "Unit" }, { label: "Lint" }],
            multiSelect: true,
          },
        ];
        const reply = await request("_x.ai/ask_user_question", { questions, mode: "default" });
        say("Got " + JSON.stringify(reply));
      } else say("Got " + JSON.stringify(await request("elicitation/create", form)));
    } else if (text.includes("crash")) {
      console.error(`boom with ${process.env.GATEWAY_KEY}`);
      process.exit(3);
    } else if (text.includes("too long")) return "max_tokens";
    else {
      const state = options.map(({ id, currentValue }) => `${id} ${currentValue}`).join(", ");
      const extra = servers.map(({ name }) => name).join(" ") || "none";
      const grok = `mode ${grokMode}, model ${models.currentModelId}, effort ${effort}`;
      say(`${opened} with ${provider === "grok" ? grok : state || "mode " + current}. `);
      say(`Servers: ${extra}. Images: ${prompt.length - 1}. Key: ${process.env.GATEWAY_KEY}.`);
    }
    if (provider === "grok")
      out({
        method: "session/update",
        params: { sessionId: session, update: { sessionUpdate: "x" }, _meta: { totalTokens: 1200 } },
      });
    else update({ sessionUpdate: "usage_update", used: 1200, size: 200000 });
    return "end_turn";
  }

  async function answer(method: string, params: Json): Promise<Json> {
    if (method === "initialize") {
      if (mode === "silent") return new Promise(() => {});
      asks = !!params.clientCapabilities.elicitation?.form;
      return {
        protocolVersion: mode === "future" ? 9 : params.protocolVersion,
        ...(mode === "registry" && {
          authMethods: [
            { id: "browser", name: "Sign in with Example" },
            { id: "key", name: "Use a key", type: "env_var" },
          ],
        }),
        ...(provider === "antigravity" && { authMethods: [{ id: "oauth-personal" }] }),
        ...(provider === "grok" && {
          authMethods: [{ id: "cached_token" }, { id: "xai.api_key" }],
          _meta: { modelState: models },
        }),
        agentCapabilities: {
          ...(mode === "registry" && {sessionCapabilities:{list:{}, delete:{}}, providers:{}, auth:{logout:{}}}),
          loadSession: mode !== "forgetful",
          promptCapabilities: { image: provider === "acp" || provider === "opencode" },
          mcpCapabilities: { http: provider === "fx" || provider === "opencode" },
          ...((provider === "fx" || provider === "opencode") && { sessionCapabilities: { resume: {} } }),
        },
      };
    }
    if (mode === "registry") {
      if (method === "session/list")
        return {
          sessions: [{ sessionId: "example-1", title: "A native conversation", cwd: params.cwd }],
        };
      if (method === "providers/list")
        return { providers: [{ providerId: "Example", supported: ["openai"], required: false }] };
      if (method === "providers/set" || method === "providers/disable" || method === "session/delete")
        return {};
      if (method === "logout") {
        rmSync(signInFile(), { force: true });
        return {};
      }
    }
    if (method === "authenticate" && mode === "registry") {
      console.error("Opened https://agents.example/login");
      writeFileSync(signInFile(), "");
      return {};
    }
    if (method === "authenticate") {
      const key = process.env.XAI_API_KEY ? "xai.api_key" : "cached_token";
      signedIn = params.methodId === (provider === "grok" ? key : "oauth-personal");
      return {};
    }
    if (["session/new", "session/load", "session/resume"].includes(method)) {
      if (mode === "registry" && !existsSync(signInFile()))
        throw { code: -32000, message: "Authentication required" };
      if (mode === "signed-out" || (["antigravity", "grok"].includes(provider) && !signedIn))
        throw { code: -32000, message: "Authentication required" };
      opened = method.replace("session/", "");
      session = params.sessionId ?? session;
      servers = params.mcpServers;
      if (opened === "load") say("An answer from before.");
      if (opened === "load" && provider === "grok") return new Promise(() => {});
      if (opened === "new")
        setTimeout(() =>
          update({
            sessionUpdate: "available_commands_update",
            availableCommands: [{ name: "tidy", description: "Tidy up", input: { hint: "[files]" } }],
          }),
        );
      return { ...(opened === "new" && { sessionId: session }), ...setup() };
    }
    if (method === "session/set_mode") {
      current = params.modeId;
      return {};
    }
    if (method === "session/set_config_option") {
      const option = options.find(({ id }) => id === params.configId)!;
      if ((option.type === "boolean") !== (params.type === "boolean"))
        throw { code: -32602, message: "Wrong type" };
      if (mode !== "stubborn") option.currentValue = params.value;
      return setup();
    }
    if (method === "session/set_model") {
      models.currentModelId = params.modelId;
      effort = params._meta?.reasoningEffort ?? "none";
      return {};
    }
    if (method === "_x.ai/interject") {
      finish("end_turn");
      say(`Also read: ${params.text}`);
      return { result: { status: "queued" } };
    }
    if (method === "_session/steer") {
      finish("end_turn");
      say(`Also read: ${params.message}`);
      return { queued: true };
    }
    if (method === "session/prompt") {
      promptId = params._meta?.promptId ?? "";
      const stopReason = await prompt(params);
      return { stopReason, usage: { inputTokens: 100, outputTokens: 20, cachedReadTokens: 900 } };
    }
    throw { code: -32601, message: "Method not found" };
  }
  while (true) {
    const { value, done } = await lines.next();
    if (done) return;
    const { id, method, params, result } = JSON.parse(value);
    if (method === "session/cancel") finish("cancelled");
    else if (method === undefined) answers.get(id)?.(result);
    else
      void answer(method, params).then(
        (result) => out({ id, result }),
        (error) => out({ id, error }),
      );
  }
}
