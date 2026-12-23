export type Change = { path: string; kind: string };
export type ToolStep = {
  id: string;
  name: string;
  detail?: string;
  output?: string;
  exitCode?: number;
  status: "running" | "completed" | "failed" | "interrupted";
  changes?: Change[];
  /** The agent this call started. The step has its status. */
  subagent?: Subagent;
};
/** An agent that Claude Code or Codex started by itself. */
export type Subagent = {
  title: string;
  /** Claude Code's name for what it is good at. */
  kind?: string;
  started: number;
  finished?: number;
  /** Its latest tool calls. Codex does not report them. */
  steps: Pick<ToolStep, "id" | "name" | "detail" | "status">[];
  result?: string;
};
type CodexItem = {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregated_output?: string;
  status?: string;
  exit_code?: unknown;
  tool?: string;
  query?: string;
  changes?: Change[];
  result?: { content?: unknown };
  error?: { message?: string };
};
type ClaudeBlock = {
  id?: string;
  type?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};

function clip(value: unknown) {
  if (typeof value !== "string") return undefined;
  return value.length > 12000 ? value.slice(0, 6000) + "\n…\n" + value.slice(-6000) : value;
}
function output(content: unknown) {
  if (!Array.isArray(content)) return clip(content);
  return clip(
    content
      .map((block) => block?.text)
      .filter((text) => typeof text === "string")
      .join("\n"),
  );
}
export function codexStep(item: CodexItem, completed: boolean): ToolStep | undefined {
  if (!item.id || !item.type || ["agent_message", "reasoning"].includes(item.type)) return;
  const exitCode =
    item.type === "command_execution" &&
    typeof item.exit_code === "number" &&
    Number.isSafeInteger(item.exit_code)
      ? item.exit_code
      : undefined;
  const failed = item.status === "failed" || item.status === "declined" || !!exitCode || !!item.error;
  const names: Record<string, string> = {
    command_execution: "Command",
    file_change: "Edit",
    mcp_tool_call: "Tool",
    web_search: "Search",
  };
  return {
    id: item.id,
    name: item.tool || names[item.type] || item.type.replaceAll("_", " "),
    detail: clip(item.command || item.query || item.changes?.map((c) => c.path).join(", ")),
    output: clip(item.error?.message || item.aggregated_output) || output(item.result?.content),
    ...(exitCode !== undefined ? { exitCode } : {}),
    status: failed ? "failed" : completed ? "completed" : "running",
    changes: completed && !failed ? item.changes : undefined,
  };
}
export function claudeStep(block: ClaudeBlock, tools: Map<string, ToolStep>): ToolStep | undefined {
  if (block.type === "tool_use" && block.id && block.name) {
    const arg = block.input;
    const path = clip(arg?.file_path ?? arg?.notebook_path);
    const step: ToolStep = {
      id: block.id,
      name: block.name,
      status: "running",
      detail: path ?? clip(arg?.command ?? arg?.pattern ?? arg?.path),
      changes:
        path && ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(block.name)
          ? [{ path, kind: block.name.toLowerCase() }]
          : undefined,
    };
    tools.set(step.id, step);
    return step;
  }
  if (block.type === "tool_result" && block.tool_use_id) {
    const step = tools.get(block.tool_use_id);
    if (!step) return;
    tools.delete(step.id);
    return { ...step, status: block.is_error ? "failed" : "completed", output: output(block.content) };
  }
}
