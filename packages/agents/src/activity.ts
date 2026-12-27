import type { AppLink } from "@w-code/contracts/frame";
import { codexCounts } from "./lineCounts";

export type Change = {
  path: string;
  kind: string;
  /** Its lines, where the agent tells enough to count them. */
  added?: number;
  removed?: number;
};
export type ToolStep = {
  id: string;
  name: string;
  detail?: string;
  /** What the agent says a command is for. */
  about?: string;
  output?: string;
  /** The host keeps more of the output than `output` holds. */
  more?: true;
  exitCode?: number;
  status: "running" | "completed" | "failed" | "interrupted";
  changes?: Change[];
  /** The subagent that ran it. Absent for the thread's own agent. */
  agent?: string;
  /** The agent this call started. The step has its status. */
  subagent?: SubagentWork;
  /** The page of its server that shows the result. The host adds it after the call. */
  app?: AppLink;
  /** What the agent asked the user. The host adds this step once the user answered or skipped. */
  asked?: Asked[];
};
/** A question without an answer or files was skipped. */
export type Asked = { question: string; answer?: string; files?: { name: string; file?: string }[] };
/** What the timeline shows of an agent that Claude Code or Codex started by itself. */
export type SubagentWork = {
  title: string;
  /** The provider's name for it, or for what it is good at. */
  kind?: string;
  started: number;
  finished?: number;
  /** Its latest tool calls. */
  steps: Pick<ToolStep, "id" | "name" | "detail" | "status">[];
  result?: string;
};
/** An entry of the list an agent keeps of what it has to do. */
export type AgentTask = { text: string; status: "pending" | "running" | "completed" };
/** The list as Claude Code, Codex or an ACP agent tells it. */
export const tasksOf = (items: { text?: unknown; status?: unknown }[]) =>
  items.slice(0, 100).flatMap(({ text, status }): AgentTask[] =>
    typeof text === "string" && text.trim()
      ? [
          {
            text: text.trim().slice(0, 300),
            status:
              status === "completed"
                ? "completed"
                : status === "in_progress" || status === "inProgress"
                  ? "running"
                  : "pending",
          },
        ]
      : [],
  );
/** What the workbench needs of a `ThreadItem` of Codex's app server. */
export type CodexItem = {
  id?: string;
  type?: string;
  text?: string;
  command?: string;
  aggregatedOutput?: string | null;
  status?: string;
  exitCode?: unknown;
  server?: string;
  tool?: string;
  query?: string;
  path?: string;
  prompt?: string | null;
  changes?: { path: string; kind: { type: string; move_path?: string | null }; diff?: string }[];
  result?: { content?: unknown } | null;
  error?: { message?: string } | null;
  agentsStates?: Record<string, { status?: string; message?: string | null } | undefined>;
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

/** More of an output than this is not part of a step. */
export const LONGEST = 12000;
export function clip(value: unknown) {
  if (typeof value !== "string") return undefined;
  return value.length > LONGEST ? value.slice(0, 6000) + "\n…\n" + value.slice(-6000) : value;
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
const codexNames: Record<string, string> = {
  commandExecution: "Command",
  fileChange: "Edit",
  mcpToolCall: "Tool",
  webSearch: "Search",
  imageView: "View image",
  contextCompaction: "Compact context",
  spawnAgent: "Agent",
};
// Messages, reasoning and what a subagent is told have events of their own or stay out.
const codexSilent = ["userMessage", "agentMessage", "reasoning", "hookPrompt", "subAgentActivity"];
export function codexStep(item: CodexItem, completed: boolean): ToolStep | undefined {
  if (!item.id || !item.type || codexSilent.includes(item.type)) return;
  const exitCode =
    item.type === "commandExecution" &&
    typeof item.exitCode === "number" &&
    Number.isSafeInteger(item.exitCode)
      ? item.exitCode
      : undefined;
  const failed = item.status === "failed" || item.status === "declined" || !!exitCode || !!item.error;
  const tool = item.tool && (codexNames[item.tool] ?? item.tool);
  const name =
    tool && item.type === "mcpToolCall" && item.server
      ? `mcp__${item.server}__${tool}`
      : tool || codexNames[item.type];
  const reports = Object.values(item.agentsStates ?? {}).flatMap((state) => state?.message ?? []);
  return {
    id: item.id,
    name: name ?? item.type.replace(/[A-Z]/g, (letter) => " " + letter.toLowerCase()),
    detail: clip(
      item.command ||
        item.query ||
        item.changes?.map((c) => c.path).join(", ") ||
        item.path ||
        item.prompt,
    ),
    output:
      clip(item.error?.message || item.aggregatedOutput) ||
      output(item.result?.content) ||
      clip(reports.join("\n\n") || undefined),
    ...(exitCode !== undefined ? { exitCode } : {}),
    status: failed ? "failed" : completed ? "completed" : "running",
    changes:
      completed && !failed
        ? item.changes?.map(({ path, kind, diff }) => ({
            path,
            kind: kind.type,
            ...codexCounts(kind.type, diff),
          }))
        : undefined,
  };
}
export function claudeStep(
  block: ClaudeBlock,
  tools: Map<string, ToolStep>,
  agent?: string,
): ToolStep | undefined {
  // The host shows the questions with their answers.
  if (block.name === "AskUserQuestion") return;
  if (block.type === "tool_use" && block.id && block.name) {
    const arg = block.input;
    const path = clip(arg?.file_path ?? arg?.notebook_path);
    const about = arg?.command ? clip(arg.description)?.trim() : undefined;
    const step: ToolStep = {
      id: block.id,
      name: block.name,
      status: "running",
      detail:
        path ??
        clip(
          arg?.command ??
            arg?.pattern ??
            arg?.path ??
            arg?.url ??
            arg?.query ??
            arg?.skill ??
            arg?.description,
        ),
      ...(about ? { about } : {}),
      changes:
        path && ["Write", "Edit", "MultiEdit", "NotebookEdit"].includes(block.name)
          ? [{ path, kind: block.name.toLowerCase() }]
          : undefined,
      ...(agent ? { agent } : {}),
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
