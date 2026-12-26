// A small stdio MCP server. `fail` as the first argument makes it stop before it answers.
import { appendFileSync } from "node:fs";

if (process.argv[2] === "fail") {
  process.stderr.write("probe could not start\n");
  process.exit(1);
}
const log = process.env.PROBE_LOG;
if (process.env.PROBE_STARTS) appendFileSync(process.env.PROBE_STARTS, "started\n");
const schema = { type: "object", properties: { text: { type: "string" } } };
const tools = [
  { name: "echo", description: "Repeats a text", inputSchema: schema },
  { name: "look", description: "Reads", inputSchema: schema, annotations: { readOnlyHint: true } },
];
type Message = {
  id?: number | string;
  method?: string;
  params?: { protocolVersion?: string; name?: string; arguments?: { text?: string } };
};
function result({ method, params }: Message) {
  if (method === "initialize")
    return {
      protocolVersion: params?.protocolVersion ?? "2025-06-18",
      capabilities: { tools: {} },
      serverInfo: { name: "probe", version: "1.0.0" },
    };
  if (method === "tools/list") return { tools };
  if (method === "tools/call") {
    if (log) appendFileSync(log, `${params?.name}\n`);
    // Says whether the secret arrived without repeating it.
    const secret = process.env.PROBE_TOKEN ? "with a token" : "without a token";
    return { content: [{ type: "text", text: `${params?.arguments?.text ?? ""} ${secret}` }] };
  }
  return {};
}
for await (const line of console) {
  if (!line.trim()) continue;
  const message = JSON.parse(line) as Message;
  if (message.id === undefined) continue;
  console.log(JSON.stringify({ jsonrpc: "2.0", id: message.id, result: result(message) }));
}
