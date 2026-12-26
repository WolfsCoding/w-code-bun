import {
  everyEdit,
  everyPage,
  everyUse,
  inWorkspace,
  thisCommand,
  thisRequest,
  type Grant,
} from "./grants";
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
  /** `preview` is Markdown that shows what the option means, such as a layout or some code. */
  options?: { label: string; description?: string; preview?: string }[];
  multiSelect?: boolean;
  /** Can be left without an answer. */
  optional?: boolean;
  /** Takes no answer besides its options. */
  closed?: boolean;
};
export type AgentRequest = Grant & {
  id: string;
  name: string;
  detail: string;
  questions?: AgentQuestion[];
  /** Values the user types into a private card. `detail` says what for. */
  secret?: { names: string[]; url?: string };
  /** One of W Code's own tools, which the user can allow in the whole project. */
  project?: { id: string; tool: string; outside: boolean };
  /** The agent reads the `feedback` of a reply that declines this. */
  feedback?: true;
};
/** A file in an answer. The agent reads `prompt`, which says where the copy is or what it holds. */
export type AnswerFile = { name: string; file?: string; prompt: string };
export type AgentReply = {
  allow: boolean;
  /** The answer to each question, under its text. */
  answers?: Record<string, string>;
  /** Files that belong to the answers. The host adds their prompts to what the agent gets. */
  files?: Record<string, AnswerFile[]>;
  /** Also allows what the request's grant covers, for as long as this says. */
  remember?: "session" | "project";
  /** Why the user declined, or what to do instead. */
  feedback?: string;
};
export type ControlRequest = {
  request_id: string;
  request: { subtype: string; tool_name: string; input: Record<string, unknown>; tool_use_id?: string };
};

const editTarget = (name: string, args: Record<string, unknown>) =>
  name === "NotebookEdit" ? args.notebook_path : args.file_path;
function grantFor(name: string, args: Record<string, unknown>, { access, cwd }: RunInput): Grant {
  const mcp = serverTool(name);
  if (mcp) return everyUse(`${mcp.tool} from ${mcp.server}`, name);
  if (CLAUDE_EDIT_TOOLS.includes(name)) return everyEdit(access, cwd, [editTarget(name, args)]);
  if (CLAUDE_COMMAND_TOOLS.includes(name)) {
    const { description, timeout, ...rest } = args;
    return thisCommand({ ...rest, shell: name });
  }
  const page = name === "WebFetch" && URL.parse(String(args.url));
  return page && page.host ? everyPage(page.host) : thisRequest(name, args);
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
                  (o.description !== undefined && typeof o.description !== "string") ||
                  (o.preview !== undefined && typeof o.preview !== "string"),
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
  const target = editTarget(name, args);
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
  const about = questions ? { questions } : { ...grantFor(name, args, input), feedback: true as const };
  const reply = await input.ask({ id: request_id, name: shown, detail, ...about });
  if (!questions && !reply.allow && typeof reply.feedback === "string" && reply.feedback.trim())
    return { ...deny, message: "The user declined this and said: " + reply.feedback.trim() };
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
