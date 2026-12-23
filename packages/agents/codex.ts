import { codexStep } from "./activity";
import type { RunAccess } from "./access";
import { codexModels, EFFORT } from "./catalog";
import { prepareInput } from "./media";
import { prepareServers } from "./mcp";
import { checkTokens, commandFor, startCli } from "./process";
import type { AgentProvider, Emit, RunInput } from "./provider";

import { codexUsage } from "./usage";

// `codex exec` has nobody to ask: a request for the user is rejected at once. So the modes
// that would ask run with `never`, and only Auto keeps requests, sent to Codex's own reviewer.
const CODEX_ACCESS: Record<RunAccess, string[]> = {
  "read-only": ["sandbox_mode=read-only", "approval_policy=never"],
  "approval-required": ["sandbox_mode=read-only", "approval_policy=never"],
  "auto-accept-edits": ["sandbox_mode=workspace-write", "approval_policy=never"],
  auto: ["sandbox_mode=workspace-write", "approval_policy=on-request", "approvals_reviewer=auto_review"],
  "full-access": ["sandbox_mode=danger-full-access", "approval_policy=never"],
};

export function buildArgs(input: RunInput, platform = process.platform): string[] {
  checkTokens(input);
  const model = input.model ? ["--model", input.model] : [];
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
    ? ["exec", "resume", ...common, input.sessionId, "-"]
    : ["exec", ...common, "-"];
}

type State = { reasoningIds: Set<string>; error?: string; text?: boolean; done?: boolean };
function parse(raw: object, emit: Emit, state: State) {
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
      const ids = state.reasoningIds;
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
}

async function run(input: RunInput, emit: Emit, [binary, ...prefix]: string[]) {
  const mcp = input.mcp && (await prepareServers(input, buildArgs(input), input.mcp));
  const args = mcp?.args ?? buildArgs(input);
  const { prompt, clean } = await prepareInput(input, binary, args);
  try {
    const cli = startCli(commandFor(binary, [...prefix, ...args]), {
      cwd: input.cwd,
      env: mcp?.env,
      signal: input.signal,
    });
    const state: State = { reasoningIds: new Set() };
    try {
      void cli.write(prompt);
      await cli.end();
      await cli.read((frame) =>
        parse(
          frame,
          (event) => {
            if (event.type === "status" && event.value === "done") state.done = true;
            if (event.type === "text") state.text = true;
            emit(event);
          },
          state,
        ),
      );
      const failure = await cli.failure("codex");
      input.signal.throwIfAborted();
      mcp?.log(await cli.stderr);
      if (state.error) throw new Error(state.error);
      if (failure) throw failure;
      if (!state.done) throw Error("Agent exited without a completion event. Check CLI compatibility.");
    } finally {
      cli.close();
    }
  } finally {
    await clean?.();
    await mcp?.clean();
  }
}

export const codex: AgentProvider = {
  command: "codex",
  run,
  models: codexModels,
  // `codex exec resume` reports the total of its session.
  sessionUsage: true,
};
