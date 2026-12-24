import { lstatSync } from "node:fs";
import { resolve, relative, isAbsolute, sep, join } from "node:path";
import type { RunInput } from "./provider";
import { serverTool } from "./mcp";

export const CLAUDE_EDIT_TOOLS = ["Edit", "MultiEdit", "Write", "NotebookEdit"];
export const CLAUDE_COMMAND_TOOLS = ["Bash", "PowerShell"];
// The one argument that says what a call does. Other tools show all of theirs.
const SUBJECT: Record<string, string | undefined> = {
  Bash: "command",
  PowerShell: "command",
  Read: "file_path",
  WebFetch: "url",
  WebSearch: "query",
};

export type AgentQuestion = {
  header?: string;
  question: string;
  options?: { label: string; description?: string }[];
  multiSelect?: boolean;
  /** Can be left without an answer. */
  optional?: boolean;
  /** Takes no answer besides its options. */
  closed?: boolean;
};
export type AgentRequest = {
  id: string;
  name: string;
  detail: string;
  questions?: AgentQuestion[];
  /** Values the user types into a private card. `detail` says what for. */
  secret?: { names: string[]; url?: string };
};
export type AgentReply = { allow: boolean; answers?: Record<string, string> };
export type ControlRequest = {
  request_id: string;
  request: { subtype: string; tool_name: string; input: Record<string, unknown>; tool_use_id?: string };
};

// Restricted Claude also checks its working directories. Reject outside and linked
// targets here before presenting an edit as a workspace-only operation.
function inWorkspace(root: string, file: unknown) {
  if (typeof file !== "string" || !file || file.includes("\0")) return false;
  const path = relative(root, resolve(root, file));
  if (!path || isAbsolute(path)) return false;
  let current = root;
  for (const part of path.split(sep)) {
    if (part === ".." || part.toLowerCase() === ".git" || part.includes(":")) return false;
    current = join(current, part);
    if (lstatSync(current, { throwIfNoEntry: false })?.isSymbolicLink()) return false;
  }
  return true;
}

// Replies carry the decision only. Never accept replacement tool arguments from the renderer.
export async function permission(frame: ControlRequest, input: RunInput) {
  const { request, request_id } = frame;
  const name = request.tool_name;
  const args = request.input;
  const deny = { behavior: "deny", message: "Permission denied." };
  if (!input.ask || typeof request_id !== "string" || !args || request.subtype !== "can_use_tool")
    return deny;
  const questions = name === "AskUserQuestion" ? (args.questions as AgentQuestion[]) : undefined;
  if (name === "AskUserQuestion") {
    if (
      !Array.isArray(questions) ||
      !questions.length ||
      questions.some(
        (q) =>
          !q ||
          typeof q.question !== "string" ||
          !q.question.trim() ||
          (q.header !== undefined && typeof q.header !== "string") ||
          (q.multiSelect !== undefined && typeof q.multiSelect !== "boolean") ||
          (q.options !== undefined &&
            (!Array.isArray(q.options) ||
              q.options.some(
                (o) =>
                  typeof o?.label !== "string" ||
                  !o.label.trim() ||
                  (o.description !== undefined && typeof o.description !== "string"),
              ))),
      )
    )
      return deny;
  }
  // Claude sends only what the thread's mode left open. A read-only turn has nothing to approve.
  if (!questions && input.access === "read-only") return deny;
  // A skill is text for Claude. What it then does is asked about like everything else.
  if (name === "Skill") return { behavior: "allow", updatedInput: args, toolUseID: request.tool_use_id };
  const edit = CLAUDE_EDIT_TOOLS.includes(name) && input.access !== "full-access";
  const command = CLAUDE_COMMAND_TOOLS.includes(name);
  const mcp = serverTool(name);
  const target = name === "NotebookEdit" ? args.notebook_path : args.file_path;
  if (edit && !inWorkspace(input.cwd, target)) return deny;
  if (command && (typeof args.command !== "string" || !args.command.trim())) return deny;
  const subject = SUBJECT[name] && args[SUBJECT[name]];
  const detail = questions
    ? ""
    : typeof subject === "string" && subject
      ? subject
      : JSON.stringify(args, null, 2);
  if (detail.length > 64000)
    return {
      ...deny,
      message: command
        ? "Command is too large to review."
        : "Change is too large to review. Send smaller edits.",
    };
  const shown = command ? "Command" : mcp ? `MCP tool ${mcp.tool} from ${mcp.server}` : name;
  const reply = await input.ask({ id: request_id, name: shown, detail, questions });
  if (!reply.allow || input.signal.aborted || (edit && !inWorkspace(input.cwd, target))) return deny;
  if (
    questions &&
    questions.some(
      (q) => typeof reply.answers?.[q.question] !== "string" || !reply.answers[q.question].trim(),
    )
  )
    return deny;
  return {
    behavior: "allow",
    updatedInput: questions
      ? {
          questions,
          answers: Object.fromEntries(questions.map((q) => [q.question, reply.answers![q.question]])),
        }
      : args,
    toolUseID: request.tool_use_id,
  };
}
