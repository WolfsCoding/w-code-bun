import { claudeStep, type ToolStep } from "./activity";
import type { RunAccess } from "./access";
import { claudeModels } from "./catalog";
import { claudeMessage, prepareInput } from "./media";
import { prepareServers } from "./mcp";
import { checkTokens, commandFor, isShim, startCli } from "./process";
import type { AgentProvider, Emit, RunInput } from "./provider";
import { permission, CLAUDE_COMMAND_TOOLS, CLAUDE_EDIT_TOOLS, type ControlRequest } from "./requests";
import { addUsage, claudeUsage, type TokenUsage } from "./usage";

const CLAUDE_READ_TOOLS = ["Read", "Grep", "Glob", "LS"];
// Restricted mode refuses bypassPermissions, so Full access allows every tool instead.
const CLAUDE_MODE: Record<RunAccess, string> = {
  "read-only": "manual",
  "approval-required": "manual",
  "auto-accept-edits": "acceptEdits",
  auto: "auto",
  "full-access": "manual",
};

export function buildArgs(input: RunInput): string[] {
  checkTokens(input);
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
    ...(input.model ? ["--model", input.model] : []),
    ...(input.sessionId ? ["--resume", input.sessionId] : []),
    // The CLI rejects this option without --resume.
    ...(input.sessionId && input.resumeSessionAt ? ["--resume-session-at", input.resumeSessionAt] : []),
  ];
}

type State = {
  error?: string;
  text?: boolean;
  tools: Map<string, ToolStep>;
  partial?: boolean;
  model?: string;
  usage?: TokenUsage;
};

function parse(raw: object, emit: Emit, state: State) {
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
}

async function run(input: RunInput, emit: Emit, [binary, ...prefix]: string[]) {
  // cmd.exe would act on these characters in the arguments of a shim.
  const unsafe = isShim(binary) && input.folders?.find((path) => /[&|<>^%!"]/.test(path));
  if (unsafe) throw Error(`This Claude Code installation cannot open the attached folder ${unsafe}`);
  const mcp = input.mcp && (await prepareServers(input, buildArgs(input), input.mcp));
  const args = mcp?.args ?? buildArgs(input);
  try {
    const { prompt } = await prepareInput(input, binary, args);
    const cli = startCli(commandFor(binary, [...prefix, ...args]), {
      cwd: input.cwd,
      env: mcp?.env,
      signal: input.signal,
    });
    const interactive = !!input.ask;
    const state: State = { tools: new Map() };
    // Whether Claude still reads messages, and whether it has one left to answer.
    let reading = interactive;
    let owed = false;
    let completed = false;
    // The messages sent into the turn that Claude has not echoed yet, oldest first.
    const unechoed: string[] = [];
    const answer = (frame: ControlRequest) =>
      permission(frame, input)
        .then(async (response) => {
          if (cli.child.exitCode !== null || input.signal.aborted || completed) return;
          await cli.write(
            JSON.stringify({
              type: "control_response",
              response: { subtype: "success", request_id: frame.request_id, response },
            }) + "\n",
          );
        })
        .catch(() => {
          state.error = "Unable to reply to Claude";
          cli.stop();
        });
    try {
      void cli.write(prompt);
      if (interactive)
        input.steering?.((text, images) => {
          if (!reading || cli.child.exitCode !== null || input.signal.aborted) return false;
          const uuid = crypto.randomUUID();
          void cli.write(claudeMessage(text, images, uuid));
          unechoed.push(uuid);
          return true;
        });
      else await cli.end();
      await cli.read((raw) => {
        const frame = raw as ControlRequest & {
          type?: string;
          subtype?: string;
          is_error?: boolean;
          isReplay?: boolean;
          uuid?: string;
        };
        if (interactive && frame.type === "control_request") return void answer(frame);
        if (mcp?.frame(raw, interactive ? (line) => void cli.write(line) : undefined)) return;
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
            void cli.end();
          }
        }
        parse(
          raw,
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
      });
      const failure = await cli.failure("claude");
      input.signal.throwIfAborted();
      if (state.error) throw new Error(state.error);
      if (failure) throw failure;
      if (!completed) throw Error("Agent exited without a completion event. Check CLI compatibility.");
    } finally {
      reading = false;
      input.steering?.();
      cli.close();
    }
  } finally {
    await mcp?.clean();
  }
}

export const claude: AgentProvider = { command: "claude", run, models: claudeModels };
