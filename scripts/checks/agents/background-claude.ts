// Runs the installed Claude Code on commands it leaves in the background, behind the host. Its model is
// a server in this script, and its settings are in a temporary folder, so no account is used.
import { join } from "node:path";
import { mkdir } from "node:fs/promises";
import { backgroundHost } from "./backgroundHost";

const claude = Bun.which("claude");
if (!claude) {
  console.log("Claude Code is not installed. Skipped.");
  process.exit(0);
}

type Block =
  { type: "text"; text: string } | { type: "tool_use"; name: string; input: Record<string, unknown> };
type Content = { type: string; text?: string; content?: unknown };
type Asked = {
  model: string;
  tools?: { name: string }[];
  messages: { role: string; content: string | Content[] }[];
};
const bash = (id: string, background: boolean): Block => ({
  type: "tool_use",
  name: "Bash",
  input: {
    command: host
      .command(id)
      .map((part) => `"${part}"`)
      .join(" "),
    description: "Run " + id,
    ...(background ? { run_in_background: true } : { timeout: 600000 }),
  },
});
/** What the model says: it runs what the last message names, and tells what it read otherwise. */
function reply({ messages, tools }: Asked): Block {
  // Claude Code can add messages of its own after the user's.
  const parts: Content[] = messages
    .slice(messages.findLastIndex((message) => message.role === "assistant") + 1)
    .flatMap(({ content }) =>
      typeof content === "string" ? [{ type: "text", text: content }] : content,
    )
    .filter(({ text }) => !text?.includes("<system-reminder>") || text.includes("task-notification"));
  const result = parts.find((part) => part.type === "tool_result");
  const read = JSON.stringify(result ? result.content : parts);
  const all = JSON.stringify(messages);
  if (result) {
    const id = /running in background with ID: (\w+)/.exec(read)?.[1];
    if (id && all.includes("AWAIT"))
      return {
        type: "tool_use",
        name: tools!.find((tool) => tool.name.endsWith("background_wait"))!.name,
        input: { ids: [id] },
      };
    const said = parts.find((part) => part.type === "text" && part.text?.includes("Hurry"));
    return { type: "text", text: said ? "Hurrying" : "Started" };
  }
  const text = parts.map((part) => part.text ?? "").join("\n");
  const [, verb, id] = /(RUN|AWAIT|BLOCK) (\w+)/.exec(text.split("Current request:").at(-1)!) ?? [];
  if (/completed|failed/.test(text) && text.includes("task-notification"))
    return { type: "text", text: "Woken" };
  if (verb) return bash(id, verb !== "BLOCK");
  return { type: "text", text: "Answer to " + text.trim() };
}
const model = Bun.serve({
  port: 0,
  hostname: "127.0.0.1",
  idleTimeout: 0,
  async fetch(request) {
    if (request.method !== "POST" || !new URL(request.url).pathname.endsWith("/messages"))
      return Response.json({}, { status: 404 });
    const asked = (await request.json()) as Asked;
    const block: Block = asked.tools?.some((tool) => tool.name === "Bash")
      ? reply(asked)
      : { type: "text", text: "{}" };
    const event = (type: string, data: object) =>
      `event: ${type}\ndata: ${JSON.stringify({ type, ...data })}\n\n`;
    const id = crypto.randomUUID().slice(0, 8);
    const [empty, delta] =
      block.type === "text"
        ? [
            { type: "text", text: "" },
            { type: "text_delta", text: block.text },
          ]
        : [
            { type: "tool_use", id: "toolu_" + id, name: block.name, input: {} },
            { type: "input_json_delta", partial_json: JSON.stringify(block.input) },
          ];
    return new Response(
      event("message_start", {
        message: {
          ...{ id: "msg_" + id, type: "message", role: "assistant", model: asked.model, content: [] },
          ...{ stop_reason: null, stop_sequence: null, usage: { input_tokens: 10, output_tokens: 1 } },
        },
      }) +
        event("content_block_start", { index: 0, content_block: empty }) +
        event("content_block_delta", { index: 0, delta }) +
        event("content_block_stop", { index: 0 }) +
        event("message_delta", {
          delta: {
            stop_reason: block.type === "text" ? "end_turn" : "tool_use",
            stop_sequence: null,
          },
          usage: { output_tokens: 5 },
        }) +
        event("message_stop", {}),
      { headers: { "content-type": "text/event-stream" } },
    );
  },
});

const host = await backgroundHost(
  { provider: "claude", model: "claude-sonnet-5-6" },
  async (profile) => {
    const env: Record<string, string | undefined> = {};
    for (const name of Object.keys(process.env))
      if (/^(CLAUDE|ANTHROPIC)/.test(name)) env[name] = undefined;
    const home = join(profile, "claude");
    await mkdir(home);
    Object.assign(env, {
      CLAUDE_CONFIG_DIR: home,
      ANTHROPIC_BASE_URL: "http://127.0.0.1:" + model.port,
      ANTHROPIC_API_KEY: "sk-ant-none",
      CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
      DISABLE_TELEMETRY: "1",
      DISABLE_AUTOUPDATER: "1",
    });
    return { command: [claude], env };
  },
);
const passed = await host.check(/"Run build" completed/);
await model.stop(true);
process.exit(passed ? 0 : 1);
