// Made-up histories of agents besides Claude Code and Codex, small enough to add up by hand.
import { Database } from "bun:sqlite";
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { LogFolders } from "../sessionLogs";
import { lines } from "./session-logs";

export const grokTurn = (session: string, time: number, modelUsage: object, prompt = "prompt-1") => ({
  timestamp: Math.floor(time / 1000),
  method: "_x.ai/session/update",
  params: {
    sessionId: session,
    update: { sessionUpdate: "turn_completed", prompt_id: prompt, usage: { modelUsage } },
    _meta: { agentTimestampMs: time },
  },
});

/** One protobuf field: a number, a text or a message made of other fields. */
export function field(number: number, value: number | string | number[]): number[] {
  const varint = (rest: number): number[] =>
    rest < 128 ? [rest] : [(rest % 128) + 128, ...varint(Math.floor(rest / 128))];
  if (typeof value === "number") return [...varint(number * 8), ...varint(value)];
  const bytes = typeof value === "string" ? [...Buffer.from(value)] : value;
  return [...varint(number * 8 + 2), ...varint(bytes.length), ...bytes];
}
type Tokens = { fresh?: number; read?: number; write?: number; output: number; thinking?: number };
export const agyUsage = (id: string, tokens: Tokens, model = 0) => [
  ...(model ? field(1, model) : []),
  ...field(2, tokens.fresh ?? 0),
  ...field(3, tokens.output),
  ...field(4, tokens.write ?? 0),
  ...field(5, tokens.read ?? 0),
  ...field(9, tokens.thinking ?? 0),
  ...field(11, id),
];
const agyTime = (time: number) => field(1, Math.floor(time / 1000));
export function agyConversation(
  path: string,
  rows: { generation?: number[]; step?: number[]; model?: string; time: number; retry?: number[] }[],
) {
  using db = new Database(path);
  db.run("CREATE TABLE gen_metadata(idx INTEGER, data BLOB)");
  db.run("CREATE TABLE steps(idx INTEGER, metadata BLOB)");
  for (const [index, { generation, step, model, time, retry }] of rows.entries()) {
    if (generation)
      db.run("INSERT INTO gen_metadata VALUES(?,?)", [
        index,
        new Uint8Array(
          field(1, [
            ...field(4, generation),
            ...(model ? field(19, model) : []),
            ...field(9, field(4, agyTime(time))),
          ]),
        ),
      ]);
    if (step)
      db.run("INSERT INTO steps VALUES(?,?)", [
        index,
        new Uint8Array([
          ...field(9, step),
          ...field(8, agyTime(time)),
          ...(retry ? field(28, field(2, retry)) : []),
        ]),
      ]);
  }
}

type Message = { id: string; session: string; time: number; model: string; tokens: object };
export function openCodeMessages(path: string, folder: string, messages: Message[]) {
  using db = new Database(path);
  db.run("PRAGMA journal_mode=WAL");
  db.run("CREATE TABLE IF NOT EXISTS session(id TEXT PRIMARY KEY, directory TEXT NOT NULL)");
  db.run(`CREATE TABLE IF NOT EXISTS message(id TEXT PRIMARY KEY, session_id TEXT NOT NULL,
    time_created INTEGER NOT NULL, time_updated INTEGER NOT NULL, data TEXT NOT NULL)`);
  for (const { id, session, time, model, tokens } of messages) {
    db.run("INSERT OR IGNORE INTO session VALUES(?,?)", [session, folder]);
    db.run("INSERT OR REPLACE INTO message VALUES(?,?,?,?,?)", [
      id,
      session,
      time,
      Date.now(),
      JSON.stringify({
        role: "assistant",
        modelID: model,
        providerID: "made-up",
        time: { created: time },
        tokens,
      }),
    ]);
  }
}

/** Sessions run in a terminal around `now`, most of them in the folder `orbit`. */
export async function agentLogsAt(root: string, orbit: string, now: number) {
  const at = (...path: string[]) => join(root, ...path);
  const old = Math.floor(now / 1000) * 1000 - 3 * 24 * 3600000;
  await Promise.all(
    [at("agy"), at("opencode"), at("grok", "g-1"), at("pi", "orbit")].map((folder) =>
      mkdir(folder, { recursive: true }),
    ),
  );
  // 100 + 900 + 50 of input and 200 of output, seen on a generation and its step: 1,250. A retry
  // on another model adds 40 + 10.
  const main = agyUsage("r-1", { fresh: 100, read: 900, write: 50, output: 200, thinking: 80 });
  agyConversation(at("agy", "conversation-1.db"), [
    {
      generation: main,
      step: main,
      model: "Gemini 3.7 Flash (High)",
      time: old,
      retry: agyUsage("r-2", { fresh: 40, output: 10 }, 1026),
    },
  ]);
  {
    // Antigravity keeps an index next to the conversations.
    using index = new Database(at("agy", "conversation_summaries.db"));
    index.run("CREATE TABLE conversation_summaries(conversation_id TEXT PRIMARY KEY, title TEXT)");
  }
  // 300 + 500 + 0 and 60 + 40 of thinking: 900. A fork repeats it, and one of its own has 100 + 20.
  const first = {
    time: old,
    model: "made-up-coder",
    tokens: { input: 300, output: 60, reasoning: 40, cache: { read: 500, write: 0 } },
  };
  openCodeMessages(at("opencode", "opencode.db"), orbit, [
    { ...first, id: "m-1", session: "oc-1" },
    { ...first, id: "m-2", session: "oc-2" },
    {
      id: "m-3",
      session: "oc-2",
      time: now - 3600000,
      model: "made-up-coder",
      tokens: { input: 100, output: 20, reasoning: 0, cache: { read: 0, write: 0 } },
    },
  ]);
  // The input holds the cached part: 2,000 + 100, and 50 + 5 of a second model: 2,155.
  await Bun.write(
    at("grok", "g-1", "updates.jsonl"),
    lines(
      { method: "session/update", params: { sessionId: "g-1", update: { sessionUpdate: "plan" } } },
      grokTurn("g-1", old, {
        "grok-made-up": {
          inputTokens: 2000,
          cachedReadTokens: 1500,
          outputTokens: 100,
          reasoningTokens: 30,
        },
        "grok-small": { inputTokens: 50, outputTokens: 5 },
      }),
    ),
  );
  // 10 + 700 + 90 and 150: 950. A summary adds 25 + 5.
  await Bun.write(
    at("pi", "orbit", "pi-1.jsonl"),
    lines(
      { type: "session", version: 3, id: "pi-1", cwd: orbit },
      {
        type: "message",
        id: "a1",
        timestamp: new Date(old).toISOString(),
        message: {
          role: "assistant",
          provider: "made-up",
          model: "pi-model",
          usage: { input: 10, output: 150, cacheRead: 700, cacheWrite: 90, reasoning: 20 },
        },
      },
      {
        type: "compaction",
        id: "a2",
        timestamp: new Date(old + 1000).toISOString(),
        usage: { input: 25, output: 5 },
      },
    ),
  );
  return {
    antigravity: [at("agy")],
    opencode: [at("opencode")],
    grok: [at("grok")],
    pi: [at("pi")],
  } satisfies LogFolders;
}
export const agentTotals = { antigravity: 1300, opencode: 1020, grok: 2155, pi: 980, all: 5455 };
