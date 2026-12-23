import { appUri, claudeName } from "../mcp/app";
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
  type?: string;
  capabilities?: string[];
  item?: {
    id?: string;
    type?: string;
    server?: string;
    tool?: string;
    status?: string;
    arguments?: Record<string, unknown>;
    result?: { content?: unknown; structured_content?: unknown; _meta?: unknown };
  };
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

/** Finds the successful calls in a CLI's frames, except of tools it says have no app. */
export function callReader(mcp: ServersForTurn) {
  const { called } = mcp;
  const started = new Map<string, Pick<ToolCall, "server" | "tool" | "input">>();
  // Codex and older versions of Claude Code do not say which tools have an app.
  let tells = false;
  const withApp = new Map<string, string[]>();
  return (raw: object) => {
    if (!called) return;
    const { type, capabilities, item, message, tool_use_result, response } = raw as Frame;
    if (capabilities?.includes("mcp_tool_ui_meta_v1")) tells = true;
    for (const { name = "", tools } of (tells && response?.response?.mcpServers) || [])
      if (tools)
        withApp.set(
          name,
          tools.filter((tool) => appUri(tool._meta)).map((tool) => claudeName(tool.name ?? "")),
        );

    if (type === "item.completed" && item?.type === "mcp_tool_call" && item.status === "completed") {
      const { id, server, tool, arguments: input = {}, result } = item;
      if (id && server && tool)
        called({
          ...{ step: id, server, tool, input },
          result: resultOf(result?.content, result?.structured_content, result?._meta),
        });
    }
    const blocks = Array.isArray(message?.content) ? message.content : [];
    for (const { type, id, name = "", input = {}, tool_use_id = "", content, is_error } of blocks) {
      const used = type === "tool_use" && id ? serverTool(name, mcp) : undefined;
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
