// An MCP server with apps, over stdio. PROBE_PAGES names a JSON file with the page of each app.
import { appendFileSync, readFileSync } from "node:fs";

const { PROBE_LOG, PROBE_PAGES, PROBE_TOKEN } = process.env;
const pages: Record<string, string> = PROBE_PAGES
  ? JSON.parse(readFileSync(PROBE_PAGES, "utf8"))
  : { chart: `<!doctype html><p>Chart ${PROBE_TOKEN}</p>` };
const inputSchema = { type: "object", properties: {} };
const readOnly = { annotations: { readOnlyHint: true } };
const tools = [
  ...Object.keys(pages).map((name) => ({
    ...{ name, title: name[0].toUpperCase() + name.slice(1), inputSchema, ...readOnly },
    _meta: { ui: { resourceUri: "ui://probe/" + name } },
  })),
  { name: "count", inputSchema, ...readOnly, _meta: { ui: { visibility: ["app"] } } },
  { name: "save", title: "Save notes", inputSchema, _meta: { ui: { visibility: ["app"] } } },
  { name: "private", inputSchema, ...readOnly, _meta: { ui: { visibility: ["model"] } } },
  { name: "stop", inputSchema, ...readOnly },
];
type Message = {
  id?: number;
  method: string;
  params?: { name?: string; uri?: string; cursor?: string; arguments?: object };
};
let calls = 0;
function result({ method, params }: Message) {
  if (method === "initialize")
    return {
      protocolVersion: "2025-06-18",
      capabilities: { tools: {}, resources: {} },
      serverInfo: { name: "probe", version: "1.0.0" },
    };
  // One tool per page.
  if (method === "tools/list") {
    const at = Number(params?.cursor ?? 0);
    return { tools: [tools[at]], ...(tools[at + 1] ? { nextCursor: String(at + 1) } : {}) };
  }
  if (method === "tools/call") {
    if (params?.name === "stop") process.exit(1);
    const text = `${params?.name} ${JSON.stringify(params?.arguments)} ${++calls} ${PROBE_TOKEN}`;
    return { content: [{ type: "text", text }], structuredContent: { calls } };
  }
  if (method === "resources/read") {
    const name = params?.uri?.slice("ui://probe/".length) ?? "";
    if (!pages[name]) throw Error(`No ${params?.uri} for ${PROBE_TOKEN}`);
    const csp = {
      connectDomains: ["https://api.example.com"],
      resourceDomains: ["https://cdn.example.com", "https: 'self'"],
    };
    return {
      contents: [
        {
          uri: params?.uri,
          mimeType: "text/html;profile=mcp-app",
          text: pages[name],
          _meta: { ui: { csp, prefersBorder: true } },
        },
      ],
    };
  }
  return {};
}
for await (const line of console) {
  if (!line.trim()) continue;
  const message = JSON.parse(line) as Message;
  if (PROBE_LOG) appendFileSync(PROBE_LOG, `${message.method} ${message.params?.name ?? ""}\n`);
  if (message.id === undefined) continue;
  let reply;
  try {
    reply = { result: result(message) };
  } catch (error) {
    reply = { error: { code: -32002, message: (error as Error).message } };
  }
  console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, ...reply }));
}
