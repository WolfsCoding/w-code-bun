// Saves a conversation with the installed Codex and Claude Code, imports it and continues it. A
// fake model server on this computer answers them. Both use an empty temporary home, so no
// account, no settings of the user and no real model are involved.
import assert from "node:assert/strict";
import { mkdir, mkdtemp, readdir, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runAgentWith, type AgentEvent } from "@w-code/agents";
import { startHost } from "../../src";
import type { SavedConversation, SavedSession, UsageRecord } from "@w-code/contracts";
import { repoPath } from "@w-code/testing/repo";

const base = await realpath(await mkdtemp(join(tmpdir(), "wcb-import-cli-")));
const work = join(base, "work");
const homes = { codex: join(base, "codex"), claude: join(base, "claude") };
for (const folder of [work, homes.codex, homes.claude]) await mkdir(folder);

let answers = 0;
const requests: Record<SavedSession["provider"], string[]> = { codex: [], claude: [] };
type Frame = { type: string; [key: string]: unknown };
const events = (list: Frame[]) =>
  new Response(list.map((data) => `event: ${data.type}\ndata: ${JSON.stringify(data)}\n\n`).join(""), {
    headers: { "content-type": "text/event-stream" },
  });
const model = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  async fetch(request) {
    const { pathname } = new URL(request.url);
    if (request.method !== "POST") return Response.json({ data: [], models: [] });
    const body = await request.json().catch(() => ({}));
    const text = "Answer " + ++answers;
    if (pathname.endsWith("/responses")) {
      requests.codex.push(JSON.stringify(body.input));
      const item = {
        type: "message",
        id: "m" + answers,
        role: "assistant",
        content: [{ type: "output_text", text }],
      };
      const usage = {
        input_tokens: 100,
        input_tokens_details: null,
        output_tokens: 10,
        output_tokens_details: null,
        total_tokens: 110,
      };
      return events([
        { type: "response.created", response: { id: "r" + answers } },
        { type: "response.output_item.done", output_index: 0, item },
        { type: "response.completed", response: { id: "r" + answers, usage } },
      ]);
    }
    if (!pathname.endsWith("/messages")) return Response.json({});
    requests.claude.push(JSON.stringify(body.messages));
    const message = {
      id: "msg_" + answers,
      type: "message",
      role: "assistant",
      model: body.model,
      content: [],
      stop_reason: null,
      stop_sequence: null,
      usage: { input_tokens: 100, output_tokens: 1 },
    };
    return events([
      { type: "message_start", message },
      { type: "content_block_start", index: 0, content_block: { type: "text", text: "" } },
      { type: "content_block_delta", index: 0, delta: { type: "text_delta", text } },
      { type: "content_block_stop", index: 0 },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn", stop_sequence: null },
        usage: { output_tokens: 10 },
      },
      { type: "message_stop" },
    ]);
  },
});
const url = "http://127.0.0.1:" + model.port;
for (const key of Object.keys(process.env))
  if (/^(claude|anthropic_|openai_|codex_)/i.test(key)) delete process.env[key];
Object.assign(process.env, {
  CODEX_HOME: homes.codex,
  CLAUDE_CONFIG_DIR: homes.claude,
  ANTHROPIC_BASE_URL: url,
  ANTHROPIC_API_KEY: "sk-fake",
  CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC: "1",
});
const installed = (name: string) => Bun.which(name) ?? assert.fail(name + " is not installed");
const fake = `{name="fake",base_url="${url}/v1",wire_api="responses",request_max_retries=0,stream_max_retries=0}`;
const programs: Record<SavedSession["provider"], string[]> = {
  codex: [installed("codex"), "-c", 'model_provider="fake"', "-c", "model_providers.fake=" + fake],
  claude: [installed("claude")],
};
const run: typeof runAgentWith = (input, emit) =>
  runAgentWith(input, emit, programs[input.provider as SavedSession["provider"]]);

async function transcripts(home: string) {
  const entries = await readdir(home, { recursive: true, withFileTypes: true });
  const files = entries.filter(
    (entry) => entry.isFile() && /^(rollout-.*|[0-9a-f-]{36})\.jsonl$/.test(entry.name),
  );
  return Object.fromEntries(
    await Promise.all(
      files.map(async ({ parentPath, name }) => [name, await Bun.file(join(parentPath, name)).text()]),
    ),
  ) as Record<string, string>;
}

const host = startHost({
  database: join(base, "state.sqlite"),
  root: work,
  assets: repoPath("examples/frontend"),
  sessions: homes,
  run: (input, emit) => run(input, emit, []),
});
async function api(name: string, args: unknown) {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  const text = await response.text();
  assert(response.ok, name + ": " + text);
  return text;
}
try {
  await Promise.all(
    (["codex", "claude"] as const).map(async (provider) => {
      // Two turns outside W Code, with every permission.
      const chosen = { provider, model: provider === "codex" ? "gpt-test" : "claude-test" };
      let sessionId: string | undefined;
      for (const prompt of ["Remember the word heron", "Say it again"])
        await run(
          {
            ...chosen,
            access: "full-access",
            cwd: work,
            prompt,
            sessionId,
            signal: AbortSignal.timeout(50_000),
          },
          (event: AgentEvent) => {
            if (event.type === "session") sessionId = event.value;
          },
          [],
        );
      const before = await transcripts(homes[provider]);
      assert.equal(Object.keys(before).length, 1);

      const listed: SavedSession[] = JSON.parse(await api("savedSessions", []));
      const session = listed.find((item) => item.provider === provider)!;
      assert.deepEqual([session.id, session.title], [sessionId, "Remember the word heron"]);
      assert.deepEqual(session.home, { project: work });
      const read: SavedConversation = JSON.parse(await api("readSession", [provider, session.id]));
      assert.deepEqual(
        read.messages.map((message) => message.role),
        ["user", "assistant", "user", "assistant"],
      );
      assert.equal(read.model, chosen.model);

      // W Code continues it, read-only this time.
      const thread = "thread-" + provider;
      const ask = async (prompt: string, sessionId: string, forkSession?: boolean) => {
        const job = {
          ...chosen,
          id: thread,
          workspace: work,
          access: "read-only",
          prompt,
          userText: prompt,
        };
        const lines = (await api("run", { ...job, sessionId, forkSession })).trim().split("\n");
        const reported = lines.map((line) => JSON.parse(line));
        assert.equal(reported.at(-1).type, "end", lines.at(-1));
        return reported.findLast((event) => event.type === "session").value as string;
      };
      const copy = await ask("And once more", session.id, true);
      assert.notEqual(copy, session.id);
      assert(requests[provider].at(-1)!.includes("Remember the word heron"));
      assert.equal(await ask("Thanks", copy), copy);
      assert(requests[provider].at(-1)!.includes("And once more"));

      const after = await transcripts(homes[provider]);
      for (const [name, text] of Object.entries(before)) assert.equal(after[name], text, name);
      if (provider === "codex") {
        const own = Object.entries(after).find(([name]) => !(name in before))![1];
        assert(own.includes('"sandbox_policy":{"type":"read-only"'));
        assert(!own.includes('"sandbox_policy":{"type":"danger-full-access"'));
      }
      const usage: UsageRecord[] = JSON.parse(await api("usage", []));
      const mine = usage.filter((record) => record.thread === thread);
      assert.deepEqual(
        mine.map(({ input, output }) => [input, output]),
        [
          [100, 10],
          [100, 10],
        ],
      );
      // Only the original is offered, and not the copy W Code works in.
      const left: SavedSession[] = JSON.parse(await api("savedSessions", []));
      assert.deepEqual(
        left.filter((item) => item.provider === provider).map((item) => item.id),
        [session.id],
      );
      console.log(provider + ": imported and continued, the saved conversation is unchanged");
    }),
  );
} finally {
  await host.close();
  await model.stop(true);
  await rm(base, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 }).catch(() => {});
}
