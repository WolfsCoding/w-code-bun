// Runs the installed Codex on commands it leaves in the background, behind the host. Its model is a
// server in this script, and its home is a temporary folder, so no account is used.
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { backgroundHost } from "./backgroundHost";

const codex = Bun.which("codex");
if (!codex) {
  console.log("Codex is not installed. Skipped.");
  process.exit(0);
}

type Item = { type: string; role?: string; content?: { text?: string }[]; output?: unknown };
/** A script for the `exec` tool of Codex, or what the model says. */
type Reply = { script: string } | { text: string };

/** What the model says: it runs what the last message names, and tells what it read otherwise. */
function reply(input: Item[]): Reply {
  const own = (item: Item) => item.role === "assistant" || item.type === "custom_tool_call";
  const parts = input.slice(input.findLastIndex(own) + 1);
  const result = parts.find((part) => part.type === "custom_tool_call_output");
  const text = parts
    .filter((part) => part.role === "user")
    .flatMap((part) => part.content ?? [])
    .map((part) => part.text ?? "")
    .join("\n");
  if (result) {
    const session = /"session_id\\*":(\d+)/.exec(JSON.stringify(result.output))?.[1];
    if (session && JSON.stringify(input).includes("AWAIT"))
      return {
        script: `const wait = ALL_TOOLS.find((tool) => tool.name.endsWith("background_wait"));
text(await tools[wait.name]({ ids: ["${session}"] }));`,
      };
    return { text: text.includes("Hurry") ? "Hurrying" : "Started" };
  }
  if (/Background command completed \(exit 0\)[^]*finished/.test(text)) return { text: "Woken" };
  const [, verb, id] = /(RUN|AWAIT|BLOCK) (\w+)/.exec(text.split("Current request:").at(-1)!) ?? [];
  if (!verb) return { text: "Answer to " + text.trim() };
  const line = host
    .command(id)
    .map((part) => `'${part}'`)
    .join(" ");
  const call = {
    cmd: process.platform === "win32" ? "& " + line : line,
    yield_time_ms: verb === "BLOCK" ? 30000 : 10000,
  };
  return { script: `text(await tools.exec_command(${JSON.stringify(call)}));` };
}
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/responses"))
      return Response.json({}, { status: 404 });
    const sent = new Uint8Array(await request.arrayBuffer());
    const zipped = request.headers.get("content-encoding") === "zstd";
    const { input } = JSON.parse(
      new TextDecoder().decode(zipped ? Bun.zstdDecompressSync(sent) : sent),
    ) as { input: Item[] };
    const id = crypto.randomUUID().slice(0, 8);
    const said = reply(input);
    const item =
      "script" in said
        ? { type: "custom_tool_call", id: "ctc_" + id, call_id: "call_" + id, name: "exec" }
        : { type: "message", id: "msg_" + id, role: "assistant" };
    const content =
      "script" in said
        ? { input: said.script }
        : { content: [{ type: "output_text", text: said.text, annotations: [] }] };
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const usage = {
      ...{ input_tokens: 10, input_tokens_details: null, output_tokens: 5 },
      ...{ output_tokens_details: null, total_tokens: 15 },
    };
    return new Response(
      event("response.created", { response: { id } }) +
        event("response.output_item.done", { output_index: 0, item: { ...item, ...content } }) +
        event("response.completed", { response: { id, usage } }),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const host = await backgroundHost({ provider: "codex", model: "gpt-6.3-astra" }, async (profile) => {
  const home = join(profile, "codex");
  await mkdir(home);
  const settings = [
    `model_provider="fake"`,
    `model_providers.fake={name="fake",base_url="http://127.0.0.1:${model.port}/v1",wire_api="responses",requires_openai_auth=false}`,
    "analytics.enabled=false",
  ];
  return {
    command: [codex],
    args: settings.flatMap((setting) => ["-c", setting]),
    env: { CODEX_HOME: home, OPENAI_API_KEY: undefined },
  };
});
const passed = await host.check(/Background command completed \(exit 0\): /);
await model.stop(true);
process.exit(passed ? 0 : 1);
