import { codexStep, claudeStep, type ToolStep } from "./activity";
import {
  permission,
  CLAUDE_COMMAND_TOOLS,
  CLAUDE_EDIT_TOOLS,
  type AgentRequest,
  type AgentReply,
  type ControlRequest,
} from "./requests";
import { claudeMessage, prepareInput } from "./media";
import { prepareServers, redactAsk, redactEvents, type ServersForTurn } from "./mcp";
import type { Access, RunAccess } from "./access";
import { EFFORT } from "./catalog";
import { addUsage, claudeUsage, codexUsage, type TokenUsage } from "./usage";
export type { AgentRequest, AgentReply, ToolStep, Access, RunAccess, TokenUsage };
export type Provider = "codex" | "claude";
export type AgentEvent =
  | { type: "text"; value: string; startsMessage?: true; commentary?: true }
  | { type: "status" | "session" | "resolved" | "cursor"; value: string }
  | { type: "tool"; value: ToolStep }
  | { type: "approval" | "input"; value: AgentRequest }
  | { type: "usage"; value: TokenUsage };
export type RunInput = {
  provider: Provider;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: string;
  sessionId?: string;
  /** Continue `sessionId` in a new session with its history. The session itself stays as it is. */
  forkSession?: boolean;
  /** Claude only. Resume the session as it was after this assistant message. */
  resumeSessionAt?: string;
  signal: AbortSignal;
  images?: string[];
  /** Folders outside `cwd` that Claude's file tools may use. Codex reads them without being told. */
  folders?: string[];
  ask?: (request: AgentRequest) => Promise<AgentReply>;
  /**
   * Called with a way to send the running turn a further message, and with nothing once the
   * turn takes none. Only Claude with `ask` offers one: `codex exec` reads a single prompt.
   */
  steering?: (steer?: Steer) => void;
  access: RunAccess;
  mcp?: ServersForTurn;
};
/** False when the turn no longer reads messages. */
export type Steer = (prompt: string, images?: string[]) => boolean;
type Emit = (event: AgentEvent) => void;

const SAFE_TOKEN = /^[\w][\w.:@/\[\]-]*$/;
const CLAUDE_READ_TOOLS = ["Read", "Grep", "Glob", "LS"];
// `codex exec` has nobody to ask: a request for the user is rejected at once. So the modes
// that would ask run with `never`, and only Auto keeps requests, sent to Codex's own reviewer.
const CODEX_ACCESS: Record<RunAccess, string[]> = {
  "read-only": ["sandbox_mode=read-only", "approval_policy=never"],
  "approval-required": ["sandbox_mode=read-only", "approval_policy=never"],
  "auto-accept-edits": ["sandbox_mode=workspace-write", "approval_policy=never"],
  auto: ["sandbox_mode=workspace-write", "approval_policy=on-request", "approvals_reviewer=auto_review"],
  "full-access": ["sandbox_mode=danger-full-access", "approval_policy=never"],
};
// Restricted mode refuses bypassPermissions, so Full access allows every tool instead.
const CLAUDE_MODE: Record<RunAccess, string> = {
  "read-only": "manual",
  "approval-required": "manual",
  "auto-accept-edits": "acceptEdits",
  auto: "auto",
  "full-access": "manual",
};

export function buildArgs(input: RunInput, platform = process.platform): string[] {
  for (const value of [input.model, input.sessionId, input.resumeSessionAt]) {
    if (value !== undefined && !SAFE_TOKEN.test(value)) throw new Error(`Unsafe argument: ${value}`);
  }
  if (input.effort && !EFFORT.test(input.effort)) throw Error("Invalid effort");
  const model = input.model ? ["--model", input.model] : [];
  if (input.provider === "codex") {
    const access = CODEX_ACCESS[input.access];
    // `exec resume` rejects -s on some versions; the config keys work for both forms.
    const common = [
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "-c",
      "features.plugins=false",
      "-c",
      "features.hooks=false",
      ...access.flatMap((setting) => ["-c", setting]),
      // Without the user's config, Codex on Windows has no sandbox that can write and
      // runs a workspace-write turn read-only.
      ...(platform === "win32" && access[0] === "sandbox_mode=workspace-write"
        ? ["-c", "windows.sandbox=unelevated"]
        : []),
      ...(input.effort ? ["-c", `model_reasoning_effort="${input.effort}"`] : []),
      ...model,
    ];
    return input.sessionId
      ? ["exec", input.forkSession ? "fork" : "resume", ...common, input.sessionId, "-"]
      : ["exec", ...common, "-"];
  }
  const tools =
    input.access === "read-only"
      ? CLAUDE_READ_TOOLS
      : [...CLAUDE_READ_TOOLS, ...CLAUDE_EDIT_TOOLS, ...CLAUDE_COMMAND_TOOLS];
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--restricted",
    "--strict-mcp-config",
    "--disable-slash-commands",
    ...(input.folders?.length ? ["--add-dir", ...input.folders] : []),
    "--tools",
    (input.ask ? [...tools, "AskUserQuestion"] : tools).join(","),
    "--permission-mode",
    CLAUDE_MODE[input.access],
    // With nobody to answer, Claude denies whatever the mode would ask about.
    ...(input.ask
      ? ["--permission-prompts", "host", "--permission-prompt-tool", "stdio"]
      : ["--permission-prompts", "none"]),
    "--allowedTools",
    (input.access === "full-access" ? tools : CLAUDE_READ_TOOLS).join(","),
    ...(input.effort ? ["--effort", input.effort] : []),
    ...model,
    ...(input.sessionId ? ["--resume", input.sessionId] : []),
    ...(input.sessionId && input.forkSession ? ["--fork-session"] : []),
    // The CLI rejects this option without --resume.
    ...(input.sessionId && input.resumeSessionAt ? ["--resume-session-at", input.resumeSessionAt] : []),
  ];
}

type StreamState = {
  reasoningIds?: Set<string>;
  error?: string;
  text?: boolean;
  tools: Map<string, ToolStep>;
  partial?: boolean;
  model?: string;
  usage?: TokenUsage;
};
type Parser = (line: unknown, emit: Emit, state: StreamState) => void;

const parseCodex: Parser = (raw, emit, state) => {
  const event = raw as {
    type?: string;
    thread_id?: string;
    item?: Parameters<typeof codexStep>[0] & { phase?: string };
    usage?: Record<string, unknown>;
    message?: string;
    error?: { message?: string };
  };
  if (event.item && ["item.started", "item.updated", "item.completed"].includes(event.type ?? "")) {
    if (event.item.type === "reasoning") {
      // Track lifecycle markers only. Never copy provider reasoning content into events.
      const id = event.item.id ?? "";
      const ids = (state.reasoningIds ??= new Set());
      if (!ids.has(id)) emit({ type: "status", value: "reasoning" });
      if (event.type === "item.completed") ids.delete(id);
      else ids.add(id);
      return;
    }
    const step = codexStep(event.item, event.type === "item.completed");
    if (step) emit({ type: "tool", value: step });
  }
  switch (event.type) {
    case "thread.started":
      if (event.thread_id) emit({ type: "session", value: event.thread_id });
      return;
    case "turn.started":
      emit({ type: "status", value: "running" });
      return;
    case "item.started":
      if (event.item?.type && event.item.type !== "agent_message")
        emit({ type: "status", value: event.item.type });
      return;
    case "item.completed":
      if (event.item?.type === "agent_message" && event.item.text)
        emit({
          type: "text",
          value: (state.text ? "\n\n" : "") + event.item.text,
          startsMessage: true,
          ...(event.item.phase === "commentary" ? { commentary: true } : {}),
        });
      return;
    case "turn.completed": {
      const usage = codexUsage(event.usage);
      if (usage) emit({ type: "usage", value: usage });
      emit({ type: "status", value: "done" });
      return;
    }
    case "turn.failed":
      state.error = event.error?.message ?? "Codex turn failed";
      return;
    case "error":
      state.error = event.message ?? "Codex error";
      return;
  }
};

const parseClaude: Parser = (raw, emit, state) => {
  const event = raw as {
    type?: string;
    subtype?: string;
    session_id?: string;
    uuid?: string;
    parent_tool_use_id?: string | null;
    is_error?: boolean;
    result?: string;
    model?: string;
    usage?: Record<string, unknown>;
    message?: { content?: (Parameters<typeof claudeStep>[0] & { text?: string })[] };
    event?: {
      type?: string;
      delta?: { type?: string; text?: string };
      content_block?: { type?: string; name?: string };
    };
  };
  if (event.type === "system" && event.subtype === "init" && event.session_id) {
    if (typeof event.model === "string") state.model = event.model;
    emit({ type: "session", value: event.session_id });
    emit({ type: "status", value: "running" });
  } else if (
    (event.type === "assistant" || event.type === "user") &&
    Array.isArray(event.message?.content)
  ) {
    let firstText = true;
    for (const block of event.message.content) {
      const step = claudeStep(block, state.tools);
      if (step) emit({ type: "tool", value: step });
      if (!state.partial && event.type === "assistant" && block.type === "text" && block.text) {
        emit({
          type: "text",
          value: (state.text ? "\n\n" : "") + block.text,
          ...(firstText ? { startsMessage: true } : {}),
        });
        firstText = false;
      }
    }
    if (event.type === "assistant") state.partial = false;
    // Subagent messages live in a side transcript that a resume cannot target.
    if (event.type === "assistant" && typeof event.uuid === "string" && !event.parent_tool_use_id)
      emit({ type: "cursor", value: event.uuid });
  } else if (event.type === "stream_event") {
    const inner = event.event;
    if (
      inner?.type === "content_block_delta" &&
      inner.delta?.type === "text_delta" &&
      inner.delta.text
    ) {
      emit({
        type: "text",
        value: (state.text && !state.partial ? "\n\n" : "") + inner.delta.text,
        ...(!state.partial ? { startsMessage: true } : {}),
      });
      state.partial = true;
    } else if (inner?.type === "content_block_start" && inner.content_block?.type === "thinking") {
      emit({ type: "status", value: "reasoning" });
    } else if (inner?.type === "content_block_start" && inner.content_block?.type === "tool_use") {
      emit({ type: "status", value: `tool:${inner.content_block.name ?? "unknown"}` });
    }
  } else if (event.type === "result") {
    const usage = claudeUsage(event.usage, state.model);
    // Claude can answer a message sent into the turn in a further turn of its own. Each
    // result counts its own turn, so the run reports their sum.
    if (usage) {
      state.usage = state.usage ? addUsage(state.usage, usage) : usage;
      emit({ type: "usage", value: state.usage });
    }
    if (event.is_error || event.subtype !== "success")
      state.error = event.result || `Claude ${event.subtype ?? "error"}`;
    else {
      if (!state.text && event.result) emit({ type: "text", value: event.result });
      emit({ type: "status", value: "done" });
    }
  }
};

export function commandFor(binary: string, args: string[]): string[] {
  // Windows cannot exec .cmd/.bat shims directly; args are validated plain tokens.
  return /\.(cmd|bat)$/i.test(binary)
    ? ["cmd.exe", "/d", "/s", "/c", binary, ...args]
    : [binary, ...args];
}

export function stopProcess(child: { pid: number; exitCode: number | null; kill: () => void }) {
  if (child.exitCode !== null) return;
  if (process.platform === "win32") {
    const stop = Bun.spawnSync(["taskkill.exe", "/PID", String(child.pid), "/T", "/F"], {
      stdout: "ignore",
      stderr: "ignore",
      timeout: 2000,
    });
    if (!stop.exitCode) return;
  }
  child.kill();
}

export async function runAgentWith(input: RunInput, emit: Emit, executable: string[]): Promise<void> {
  if (!input.mcp) return runCli(input, emit, executable);
  const mcp = await prepareServers(input, buildArgs(input), input.mcp);
  const events = redactEvents(input.mcp, emit);
  const ask = input.ask && redactAsk(input.mcp, input.ask);
  try {
    await runCli({ ...input, ask }, events.send, executable, mcp);
  } catch (error) {
    throw new Error(mcp.redact(error instanceof Error ? error.message : String(error)));
  } finally {
    events.end();
    await mcp.clean();
  }
}

async function runCli(
  input: RunInput,
  emit: Emit,
  executable: string[],
  mcp?: Awaited<ReturnType<typeof prepareServers>>,
): Promise<void> {
  if (input.signal.aborted) throw new Error("Aborted");
  const [binary, ...prefix] = executable;
  if (!binary) throw new Error(`${input.provider} CLI not found`);
  // cmd.exe would act on these characters in the arguments of a shim.
  const unsafe = /\.(cmd|bat)$/i.test(binary) && input.folders?.find((path) => /[&|<>^%!"]/.test(path));
  if (unsafe)
    throw Error(`This ${input.provider} installation cannot open the attached folder ${unsafe}`);
  const args = mcp?.args ?? buildArgs(input);
  const { prompt, clean } = await prepareInput(input, binary, args);
  try {
    input.signal.throwIfAborted();
    const child = Bun.spawn(commandFor(binary, [...prefix, ...args]), {
      cwd: input.cwd,
      env: { ...process.env, ...mcp?.env },
      stdin: "pipe",
      stdout: "pipe",
      stderr: "pipe",
    });
    const onAbort = () => stopProcess(child);
    input.signal.addEventListener("abort", onAbort, { once: true });
    const stderr = new Response(child.stderr).text();
    const parse = input.provider === "codex" ? parseCodex : parseClaude;
    const state: StreamState = { tools: new Map() };
    const interactive = input.provider === "claude" && !!input.ask;
    // Whether Claude still reads messages, and whether it has one left to answer.
    let reading = interactive;
    let owed = false;
    // The messages sent into the turn that Claude has not echoed yet, oldest first.
    const unechoed: string[] = [];
    try {
      child.stdin.write(prompt);
      if (interactive) await child.stdin.flush();
      else await child.stdin.end();
      if (interactive)
        input.steering?.((text, images) => {
          if (!reading || child.exitCode !== null || input.signal.aborted) return false;
          const uuid = crypto.randomUUID();
          child.stdin.write(claudeMessage(text, images, uuid));
          void child.stdin.flush();
          unechoed.push(uuid);
          return true;
        });
      const decoder = new TextDecoder();
      let buffer = "";
      let completed = false;
      const handle = (line: string) => {
        if (!line.trim()) return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(line);
        } catch {
          return; // CLIs print occasional non-JSON noise on stdout.
        }
        if (!parsed || typeof parsed !== "object") return;
        const frame = parsed as ControlRequest & {
          type?: string;
          subtype?: string;
          is_error?: boolean;
          isReplay?: boolean;
          uuid?: string;
        };
        if (interactive && frame.type === "control_request") {
          void permission(frame, input)
            .then(async (response) => {
              if (child.exitCode !== null || input.signal.aborted || completed) return;
              child.stdin.write(
                JSON.stringify({
                  type: "control_response",
                  response: { subtype: "success", request_id: frame.request_id, response },
                }) + "\n",
              );
              await child.stdin.flush();
            })
            .catch(() => {
              state.error = "Unable to reply to Claude";
              onAbort();
            });
          return;
        }
        const send = (line: string) => {
          child.stdin.write(line);
          void child.stdin.flush();
        };
        if (mcp?.frame(parsed, interactive ? send : undefined)) return;
        // Claude echoes a message in the turn that takes it. Several taken together share the
        // echo of the newest.
        if (interactive && frame.type === "user" && frame.isReplay && frame.uuid)
          unechoed.splice(0, unechoed.indexOf(frame.uuid) + 1);
        if (interactive && frame.type === "result") {
          // A message Claude took in too late for this turn gets a turn and a result of its
          // own, yet Claude Code 2.1.355 reports queued_turn_count 0 before it. So the run
          // ends with the first result that leaves no message without its echo.
          owed = !frame.is_error && frame.subtype === "success" && unechoed.length > 0;
          if (!owed) {
            reading = false;
            input.steering?.();
            void child.stdin.end();
          }
        }
        parse(
          parsed,
          (event) => {
            if (event.type === "status" && event.value === "done") {
              if (owed) return;
              completed = true;
            }
            if (event.type === "text") state.text = true;
            emit(event);
          },
          state,
        );
      };
      for await (const chunk of child.stdout) {
        buffer += decoder.decode(chunk, { stream: true });
        let newline: number;
        while ((newline = buffer.indexOf("\n")) >= 0) {
          handle(buffer.slice(0, newline));
          buffer = buffer.slice(newline + 1);
        }
      }
      handle(buffer + decoder.decode());
      const exitCode = await child.exited;
      if (input.signal.aborted) throw new Error("Aborted");
      if (mcp && input.provider === "codex") mcp.log(await stderr);
      if (state.error) throw new Error(state.error);
      if (exitCode !== 0) {
        const detail = (await stderr).trim().split("\n").slice(-5).join("\n");
        throw new Error(`${input.provider} exited with code ${exitCode}${detail ? `: ${detail}` : ""}`);
      }
      if (!completed) throw Error("Agent exited without a completion event. Check CLI compatibility.");
    } finally {
      reading = false;
      input.steering?.();
      input.signal.removeEventListener("abort", onAbort);
      if (child.exitCode === null) child.kill();
    }
  } finally {
    await clean?.();
  }
}

export function runAgent(input: RunInput, emit: Emit): Promise<void> {
  const binary = Bun.which(input.provider);
  return runAgentWith(input, emit, binary ? [binary] : []);
}

export async function availableProviders(): Promise<{ codex: boolean; claude: boolean }> {
  return { codex: Bun.which("codex") !== null, claude: Bun.which("claude") !== null };
}
