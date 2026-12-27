// A fake `codex app-server`: one thread, scripted turns, no model. The mode picks the script.
// "remember" keeps its sessions in the file FAKE_CODEX_SESSIONS names, and answers with their turns.
import { existsSync, readFileSync, writeFileSync } from "node:fs";

type Json = Record<string, unknown>;
type Lines = AsyncIterator<string>;
type Frame = { id?: number | string; method?: string; params?: any; result?: any };
type Session = { historyMode: string; turns: { id: string; text: string }[] };

const usage = (input: number, cached: number, output: number, reasoning: number) => ({
  totalTokens: input + output,
  inputTokens: input,
  cachedInputTokens: cached,
  outputTokens: output,
  reasoningOutputTokens: reasoning,
});

export async function fakeCodex(mode: string, args: string[], lines: Lines) {
  const out = (value: unknown) => process.stdout.write(`${JSON.stringify(value)}\n`);
  const notify = (method: string, params: Json) => out({ method, params });
  let thread = "thread-1";
  let turns = 0;
  let turn = "";
  const file = mode === "remember" ? process.env.FAKE_CODEX_SESSIONS! : "";
  const saved: Record<string, Session> = existsSync(file) ? JSON.parse(readFileSync(file, "utf8")) : {};
  const change = (id: string, session: Session) => {
    saved[id] = session;
    writeFileSync(file, JSON.stringify(saved));
  };
  let goal: { objective: string; status: string } | undefined;
  const answers = new Map<number | string, (result: any) => void>();
  const steers: string[] = [];
  let steered = () => {};

  const ask = (method: string, params: Json) =>
    new Promise<any>((resolve) => {
      const id = "ask-" + (answers.size + 1);
      answers.set(id, resolve);
      out({ id, method, params: { threadId: thread, turnId: turn, ...params } });
    });
  const item = (value: Json, completed = true, threadId = thread) =>
    notify(completed ? "item/completed" : "item/started", { threadId, turnId: turn, item: value });
  const say = (text: string, id = "message-" + turns) => {
    item({ type: "agentMessage", id, text: "" }, false);
    notify("item/agentMessage/delta", { threadId: thread, turnId: turn, itemId: id, delta: text });
    item({ type: "agentMessage", id, text });
  };
  const start = () => {
    turn = file ? crypto.randomUUID() : "turn-" + ++turns;
    notify("turn/started", { threadId: thread, turn: { id: turn, status: "inProgress" } });
  };
  const end = (status = "completed", error?: Json) => {
    const ended = turn;
    turn = "";
    notify("turn/completed", { threadId: thread, turn: { id: ended, status, error: error ?? null } });
  };
  const setGoal = (next: typeof goal) => {
    goal = next;
    notify("thread/goal/updated", { threadId: thread, goal });
  };

  /** One change or command, asked about as the turn's policy says. */
  async function act(kind: "requests" | "command", params: any) {
    const command = kind === "command";
    const { approvalPolicy: policy, approvalsReviewer: reviewer, sandboxPolicy: sandbox } = params;
    const change = { path: "src/search.ts", kind: { type: "update" }, diff: "-left\n+right" };
    const step = command
      ? { type: "commandExecution", id: "act", command: "bun test" }
      : { type: "fileChange", id: "act", changes: [change] };
    item({ ...step, status: "inProgress" }, false);
    const asks = policy === "untrusted" || (policy === "on-request" && command && reviewer === "user");
    const allowed = asks
      ? (
          await ask(`item/${command ? "commandExecution" : "fileChange"}/requestApproval`, {
            itemId: "act",
            startedAtMs: Date.now() + Math.random(),
            ...(command ? { command: "bun test", cwd: "." } : {}),
          })
        ).decision === "accept"
      : sandbox.type !== "readOnly";
    item({
      ...step,
      status: allowed ? "completed" : "declined",
      ...(command && allowed ? { exitCode: 0 } : {}),
    });
  }

  async function play(params: any) {
    const prompt: string = params.input[0].text;
    const { input, threadId, ...settings } = params;
    if (input.length > 1) settings.attached = input.slice(1);
    if (mode === "hang") return;
    if (mode === "remember") {
      const session = saved[thread];
      change(thread, { ...session, turns: [...session.turns, { id: turn, text: prompt }] });
      // Every turn takes ten tokens, and a session counts those of its turns.
      const [last, total] = [1, session.turns.length + 1].map((n) => usage(10 * n, 0, 0, 0));
      notify("thread/tokenUsage/updated", {
        threadId: thread,
        turnId: turn,
        tokenUsage: { total, last, modelContextWindow: 272000 },
      });
      if (prompt.includes("wait")) return say("Waiting");
      say("Remembers: " + (session.turns.map(({ text }) => text).join(", ") || "nothing"));
      return end(prompt.includes("fail") ? "failed" : "completed", { message: "It failed" });
    }
    if (mode === "crash") {
      process.stderr.write("boom\n");
      process.exit(3);
    }
    if (mode === "account") {
      say(`home ${process.env.CODEX_HOME}, ${args.join(" ")}`);
      return end();
    }
    if (mode === "requests" || mode === "command") {
      await act(mode, params);
      say("First second");
      return end();
    }
    if (mode === "command-review") {
      // Codex can request a review even with sandbox approvals disabled.
      const { decision } = await ask("item/commandExecution/requestApproval", {
        itemId: "cleanup",
        kind: "command",
        command: "Remove-Item -LiteralPath test-build -Recurse -Force",
        ...JSON.parse(prompt),
      });
      say(decision);
      return end();
    }
    if (mode === "messages") {
      for (const phase of ["commentary", "final_answer"])
        item({ type: "agentMessage", id: phase, phase, text: phase });
      return end();
    }
    if (mode === "question") {
      const { answers: given } = await ask("item/tool/requestUserInput", {
        itemId: "question",
        questions: [
          {
            id: "files",
            header: "Files",
            question: "Which files?",
            options: [{ label: "Sources", description: "" }],
          },
        ],
      });
      say("Answer: " + given.files?.answers.join());
      return end();
    }
    if (mode === "mcp-ask") {
      const reply = await ask("mcpServer/elicitation/request", {
        serverName: "notes",
        mode: "form",
        message: "Allow notes to run add?",
        requestedSchema: { type: "object", properties: {} },
        _meta: {
          codex_approval_kind: "mcp_tool_call",
          tool_name: "add",
          tool_params: { text: "hi" },
        },
      });
      say("MCP " + reply.action);
      return end();
    }
    if (mode === "steer-dies") return say("Listening");
    if (mode === "steer") {
      item({ type: "commandExecution", id: "work", command: "bun test", status: "inProgress" }, false);
      if (!steers.length) await new Promise<void>((resolve) => (steered = resolve));
      item({
        type: "commandExecution",
        id: "work",
        command: "bun test",
        status: "completed",
        exitCode: 0,
      });
      say("Steered: " + steers.join(" and "));
      return end();
    }
    if (mode === "tasks") {
      const plan = (first: string, second: string) =>
        notify("turn/plan/updated", {
          ...{ threadId: thread, turnId: turn, explanation: null },
          plan: [
            { step: "Read the code", status: first },
            { step: "Write the test", status: second },
          ],
        });
      plan("inProgress", "pending");
      plan("completed", "inProgress");
      return end();
    }
    if (mode === "output") {
      const command = { type: "commandExecution", id: "work", command: "bun test" };
      const delta = (value: string) =>
        notify("item/commandExecution/outputDelta", {
          ...{ threadId: thread, turnId: turn, itemId: "work", delta: value },
        });
      item({ ...command, status: "inProgress" }, false);
      delta("\u001b[32mone\u001b[0m\n");
      delta("two\n");
      const aggregatedOutput = "one\ntwo\n" + "more\n".repeat(4000);
      item({ ...command, status: "completed", exitCode: 0, aggregatedOutput });
      return end();
    }
    if (mode === "agents") {
      const child = "agent-1";
      const spawn = {
        type: "collabAgentToolCall",
        id: "spawn",
        tool: "spawnAgent",
        prompt: "Look around",
      };
      item({ ...spawn, status: "inProgress", receiverThreadIds: [] }, false);
      notify("thread/started", {
        thread: { id: child, parentThreadId: thread, agentNickname: "Scout" },
      });
      item({ ...spawn, status: "completed", receiverThreadIds: [child] });
      notify("turn/started", { threadId: child, turn: { id: "child-turn", status: "inProgress" } });
      item(
        { type: "commandExecution", id: "look", command: "ls", status: "completed", exitCode: 0 },
        true,
        child,
      );
      item({ type: "agentMessage", id: "found", text: "Found it" }, true, child);
      say("Scout is looking");
      end();
      // The subagent outlives the turn, and Codex reads its report in a turn of its own.
      notify("turn/completed", { threadId: child, turn: { id: "child-turn", status: "completed" } });
      start();
      say("Scout found it");
      return end();
    }
    if (mode === "lost-agent") {
      const call = { type: "collabAgentToolCall", status: "completed", receiverThreadIds: ["agent-1"] };
      item({ ...call, id: "spawn", tool: "spawnAgent", prompt: "Look around" });
      const agentsStates = { "agent-1": { status: "shutdown", message: null } };
      item({ ...call, id: "close", tool: "closeAgent", agentsStates });
      say("Closed it");
      return end();
    }
    const total = usage(1200, 800, 300, 100);
    if (mode === "usage")
      notify("thread/tokenUsage/updated", {
        threadId: thread,
        turnId: turn,
        tokenUsage: { total, last: usage(900, 800, 100, 0), modelContextWindow: 272000 },
      });
    if (mode === "markers")
      for (const id of ["one", "two"]) {
        if (id === "one")
          item({ type: "reasoning", id, summary: ["SENTINEL"], content: ["SENTINEL"] }, false);
        item({ type: "reasoning", id, summary: ["SENTINEL"], content: ["SENTINEL"] });
      }
    process.stdout.write("not json noise\n");
    if (mode === "fail") return end("failed", { message: "rate limited" });
    if (mode === "limit")
      return end("failed", {
        message: "You've hit your usage limit.",
        codexErrorInfo: "usageLimitExceeded",
      });
    say(
      mode === "mcp"
        ? mcpText()
        : `args=${args.join(" ")}|turn=${JSON.stringify(settings)}|prompt=${prompt}`,
    );
    end();
    // Codex carries an active goal on in turns of its own until the goal is met.
    if (goal?.status === "active") pursue();
  }
  const pursue = () => {
    start();
    say("Goal reached");
    setGoal({ ...goal!, status: "complete" });
    end();
  };

  // Lists the servers it was given with the secrets it got for them. `fail` does not start.
  function mcpText() {
    const settings = args.filter((_, i) => args[i - 1] === "-c" && args[i].startsWith("mcp_servers."));
    const { mcp_servers = {} } = Bun.TOML.parse(settings.join("\n")) as {
      mcp_servers?: Record<
        string,
        { args?: string[]; env_vars?: string[]; env_http_headers?: Record<string, string> }
      >;
    };
    const parts = Object.entries(mcp_servers).map(([name, server]) => {
      if (server.args?.includes("fail"))
        notify("mcpServer/startupStatus/updated", {
          name,
          status: "failed",
          error: "Connection closed",
        });
      const [key] = [...(server.env_vars ?? []), ...Object.values(server.env_http_headers ?? {})];
      return `${name}:${(key && process.env[key]) || ""}`;
    });
    return parts.join(" ") || "no servers";
  }

  const load = (params: any) => {
    thread = params.threadId ?? (file ? crypto.randomUUID() : thread);
    if (file && !saved[thread]) change(thread, { historyMode: "paginated", turns: [] });
    return { thread: { id: thread }, model: params.model ?? "gpt-test" };
  };
  const methods: Record<string, (params: any) => unknown> = {
    initialize: () => ({ userAgent: "fake" }),
    "config/read": () => ({ config: {}, layers: [], origins: {} }),
    "thread/start": load,
    "thread/resume": load,
    "thread/fork": (params) => {
      const threadId = "fork-of-" + params.threadId;
      if (file) {
        const { turns, historyMode } = saved[params.threadId];
        const through = turns.findIndex(({ id }) => id === params.lastTurnId);
        change(threadId, { historyMode, turns: turns.slice(0, through < 0 ? undefined : through + 1) });
      }
      return load({ ...params, threadId });
    },
    "thread/read": ({ threadId }) => ({ thread: { id: threadId, ...saved[threadId] } }),
    // One turn to a page.
    "thread/turns/list": ({ threadId, cursor }) => {
      const newest = saved[threadId].turns.toReversed();
      const at = Number(cursor ?? 0);
      return {
        data: newest.slice(at, at + 1).map(({ id }) => ({ id })),
        nextCursor: at + 1 < newest.length ? String(at + 1) : null,
      };
    },
    "thread/revert": ({ threadId, beforeTurnId }) => {
      const { historyMode, turns } = saved[threadId];
      if (historyMode !== "paginated") throw Error("thread/revert only supports paginated threads");
      const at = turns.findIndex(({ id }) => id === beforeTurnId);
      change(threadId, { historyMode, turns: turns.slice(0, at) });
      return { thread: { id: threadId } };
    },
    "thread/goal/get": () => ({ goal: goal ?? null }),
    "thread/goal/set": ({ objective, status }) => {
      const wakes = status === "active" && goal?.status === "paused" && !turn;
      setGoal({ objective: objective ?? goal!.objective, status: status ?? "active" });
      if (wakes) setTimeout(pursue);
      return { goal };
    },
    "thread/goal/clear": () => {
      goal = undefined;
      notify("thread/goal/cleared", { threadId: thread });
      return { cleared: true };
    },
    "thread/compact/start": () => {
      setTimeout(() => {
        start();
        item({ type: "contextCompaction", id: "compact" }, false);
        item({ type: "contextCompaction", id: "compact" });
        end();
      });
      return {};
    },
    "skills/extraRoots/set": () => ({}),
    "skills/list": ({ cwds }) => ({
      data: [
        {
          cwd: cwds[0],
          errors: [],
          skills: [
            { name: "tidy", description: "Tidy the code", path: "/skills/tidy/SKILL.md", enabled: true },
          ],
        },
      ],
    }),
    "account/rateLimits/read": () => ({
      rateLimits: {
        limitId: "codex",
        primary: { usedPercent: 100, windowDurationMins: 300, resetsAt: 1_900_000_000 },
      },
    }),
    "turn/start": (params) => {
      start();
      void play(params);
      return { turn: { id: turn, status: "inProgress" } };
    },
    "turn/steer": ({ input }) => {
      if (mode === "steer-dies") process.exit(3);
      steers.push(input[0].text);
      steered();
      return { turnId: turn };
    },
    "turn/interrupt": () => {
      if (turn) setTimeout(() => end("interrupted"));
      return {};
    },
  };

  for (;;) {
    const line = await lines.next();
    if (line.done) return;
    const { id, method, params, result }: Frame = JSON.parse(line.value);
    if (!method) {
      if (id !== undefined) answers.get(id)?.(result);
      continue;
    }
    if (id === undefined) continue;
    const handle = methods[method];
    if (handle) out({ id, result: handle(params) });
    else out({ id, error: { code: -32601, message: "Unknown method " + method } });
  }
}
