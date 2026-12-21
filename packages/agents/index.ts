export type Provider = "codex" | "claude";
export type Access = "read-only" | "workspace-write";
export type AgentEvent = { type: "text" | "status" | "session"; value: string };
export type RunInput = {
  provider: Provider;
  cwd: string;
  prompt: string;
  model?: string;
  effort?: "low" | "medium" | "high";
  sessionId?: string;
  signal: AbortSignal;
  access: Access;
};
type Emit = (event: AgentEvent) => void;

const SAFE_TOKEN = /^[\w][\w.:@/\[\]-]*$/;
const CLAUDE_READ_TOOLS = ["Read", "Grep", "Glob", "LS"];
const CLAUDE_WRITE_TOOLS = [...CLAUDE_READ_TOOLS, "Edit", "MultiEdit", "Write", "NotebookEdit"];

export function buildArgs(input: RunInput): string[] {
  for (const value of [input.model, input.sessionId]) {
    if (value !== undefined && !SAFE_TOKEN.test(value)) throw new Error(`Unsafe argument: ${value}`);
  }
  if (input.effort && !["low", "medium", "high"].includes(input.effort)) throw Error("Invalid effort");
  const model = input.model ? ["--model", input.model] : [];
  if (input.provider === "codex") {
    // `exec resume` rejects -s on some versions; the config key works for both forms.
    const common = [
      "--json",
      "--skip-git-repo-check",
      "--ignore-user-config",
      "-c",
      "features.plugins=false",
      "-c",
      "features.hooks=false",
      "-c",
      `sandbox_mode=${input.access}`,
      ...(input.effort ? ["-c", `model_reasoning_effort="${input.effort}"`] : []),
      ...model,
    ];
    return input.sessionId
      ? ["exec", "resume", ...common, input.sessionId, "-"]
      : ["exec", ...common, "-"];
  }
  const tools = input.access === "read-only" ? CLAUDE_READ_TOOLS : CLAUDE_WRITE_TOOLS;
  return [
    "-p",
    "--output-format",
    "stream-json",
    "--verbose",
    "--include-partial-messages",
    "--restricted",
    "--strict-mcp-config",
    "--disable-slash-commands",
    "--tools",
    tools.join(","),
    // dontAsk denies any tool not listed instead of prompting; never bypassPermissions.
    "--permission-mode",
    "dontAsk",
    "--allowedTools",
    tools.join(","),
    ...(input.effort ? ["--effort", input.effort] : []),
    ...model,
    ...(input.sessionId ? ["--resume", input.sessionId] : []),
  ];
}

type Parser = (line: unknown, emit: Emit, state: { error?: string; text?: boolean }) => void;

const parseCodex: Parser = (raw, emit, state) => {
  const event = raw as {
    type?: string;
    thread_id?: string;
    item?: { type?: string; text?: string };
    message?: string;
    error?: { message?: string };
  };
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
        emit({ type: "text", value: event.item.text });
      return;
    case "turn.completed":
      emit({ type: "status", value: "done" });
      return;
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
    is_error?: boolean;
    result?: string;
    event?: {
      type?: string;
      delta?: { type?: string; text?: string };
      content_block?: { type?: string; name?: string };
    };
  };
  if (event.type === "system" && event.subtype === "init" && event.session_id) {
    emit({ type: "session", value: event.session_id });
    emit({ type: "status", value: "running" });
  } else if (event.type === "stream_event") {
    const inner = event.event;
    if (
      inner?.type === "content_block_delta" &&
      inner.delta?.type === "text_delta" &&
      inner.delta.text
    ) {
      emit({ type: "text", value: inner.delta.text });
    } else if (inner?.type === "content_block_start" && inner.content_block?.type === "tool_use") {
      emit({ type: "status", value: `tool:${inner.content_block.name ?? "unknown"}` });
    }
  } else if (event.type === "result") {
    if (event.is_error || event.subtype !== "success")
      state.error = event.result || `Claude ${event.subtype ?? "error"}`;
    else {
      if (!state.text && event.result) emit({ type: "text", value: event.result });
      emit({ type: "status", value: "done" });
    }
  }
};

function commandFor(binary: string, args: string[]): string[] {
  // Windows cannot exec .cmd/.bat shims directly; args are validated plain tokens.
  return /\.(cmd|bat)$/i.test(binary)
    ? ["cmd.exe", "/d", "/s", "/c", binary, ...args]
    : [binary, ...args];
}

export async function runAgentWith(input: RunInput, emit: Emit, executable: string[]): Promise<void> {
  if (input.signal.aborted) throw new Error("Aborted");
  const [binary, ...prefix] = executable;
  if (!binary) throw new Error(`${input.provider} CLI not found`);
  const child = Bun.spawn(commandFor(binary, [...prefix, ...buildArgs(input)]), {
    cwd: input.cwd,
    stdin: new TextEncoder().encode(input.prompt),
    stdout: "pipe",
    stderr: "pipe",
  });
  const onAbort = () => {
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
  };
  input.signal.addEventListener("abort", onAbort, { once: true });
  const stderr = new Response(child.stderr).text();
  const parse = input.provider === "codex" ? parseCodex : parseClaude;
  const state: { error?: string; text?: boolean } = {};
  try {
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
      parse(
        parsed,
        (event) => {
          if (event.type === "status" && event.value === "done") completed = true;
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
    if (state.error) throw new Error(state.error);
    if (exitCode !== 0) {
      const detail = (await stderr).trim().split("\n").slice(-5).join("\n");
      throw new Error(`${input.provider} exited with code ${exitCode}${detail ? `: ${detail}` : ""}`);
    }
    if (!completed) throw Error("Agent exited without a completion event. Check CLI compatibility.");
  } finally {
    input.signal.removeEventListener("abort", onAbort);
    if (child.exitCode === null) child.kill();
  }
}

export function runAgent(input: RunInput, emit: Emit): Promise<void> {
  const binary = Bun.which(input.provider);
  return runAgentWith(input, emit, binary ? [binary] : []);
}

export async function availableProviders(): Promise<{ codex: boolean; claude: boolean }> {
  return { codex: Bun.which("codex") !== null, claude: Bun.which("claude") !== null };
}
