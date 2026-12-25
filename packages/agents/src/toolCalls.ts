import { appUri, claudeName } from "@w-code/mcp/app";
import { serverTool, type ServersForTurn } from "./mcp";

export type ToolResult = { content: unknown[]; structuredContent?: unknown; _meta?: unknown };
/** A finished call of a server's tool with all it was given and gave. A step has only its text. */
export type ToolCall = {
  step: string;
  server: string;
  tool: string;
  input: Record<string, unknown>;
  result: ToolResult;
};

type Block = {
  type?: string;
  id?: string;
  name?: string;
  input?: Record<string, unknown>;
  tool_use_id?: string;
  content?: unknown;
  is_error?: boolean;
};
type Frame = {
  capabilities?: string[];
  message?: { content?: Block[] };
  tool_use_result?: { content?: unknown; structuredContent?: unknown; _meta?: unknown };
  response?: {
    response?: { mcpServers?: { name?: string; tools?: { name?: string; _meta?: unknown }[] }[] };
  };
};

function resultOf(content: unknown, structuredContent: unknown, _meta: unknown): ToolResult {
  return {
    // Claude makes one text out of text blocks.
    content: Array.isArray(content)
      ? content
      : typeof content === "string"
        ? [{ type: "text", text: content }]
        : [],
    ...(structuredContent ? { structuredContent } : {}),
    ...(_meta ? { _meta } : {}),
  };
}

/** The successful call in an item that Codex completed. Codex does not say which tools have an app. */
export function codexCall(item: object): ToolCall | undefined {
  const {
    id,
    type,
    server,
    tool,
    status,
    arguments: input,
    result,
  } = item as Partial<Omit<ToolCall, "input" | "result">> & {
    id?: string;
    type?: string;
    status?: string;
    arguments?: Record<string, unknown> | null;
    result?: Partial<ToolResult> | null;
  };
  if (type !== "mcpToolCall" || status !== "completed" || !id || !server || !tool) return;
  return {
    ...{ step: id, server, tool, input: input ?? {} },
    result: resultOf(result?.content, result?.structuredContent, result?._meta),
  };
}

/** Finds the successful calls in Claude's frames, except of tools it says have no app. */
export function callReader({ called }: Pick<ServersForTurn, "called">) {
  const started = new Map<string, Pick<ToolCall, "server" | "tool" | "input">>();
  // Older versions do not say which tools have an app.
  let tells = false;
  const withApp = new Map<string, string[]>();
  return (raw: object) => {
    if (!called) return;
    const { capabilities, message, tool_use_result, response } = raw as Frame;
    if (capabilities?.includes("mcp_tool_ui_meta_v1")) tells = true;
    for (const { name = "", tools } of (tells && response?.response?.mcpServers) || [])
      if (tools)
        withApp.set(
          name,
          tools.filter((tool) => appUri(tool._meta)).map((tool) => claudeName(tool.name ?? "")),
        );
    const blocks = Array.isArray(message?.content) ? message.content : [];
    for (const { type, id, name = "", input = {}, tool_use_id = "", content, is_error } of blocks) {
      const used = type === "tool_use" && id ? serverTool(name) : undefined;
      if (used && withApp.get(used.server)?.includes(used.tool) !== false)
        started.set(id!, { ...used, input });
      const call = type === "tool_result" ? started.get(tool_use_id) : undefined;
      if (!call) continue;
      started.delete(tool_use_id);
      if (is_error) continue;
      const whole = blocks.length === 1 ? tool_use_result : undefined;
      called({
        ...{ step: tool_use_id, ...call },
        result: resultOf(whole?.content ?? content, whole?.structuredContent, whole?._meta),
      });
    }
  };
}
