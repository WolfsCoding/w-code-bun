// Made-up session logs, small enough to add up by hand. The sums are next to each file.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import type { LogFolders } from "../sessionLogs";

const iso = (time: number) => new Date(time).toISOString();
type Counts = { fresh?: number; read?: number; write?: number; output: number; thinking?: number };
const claudeCounts = ({ fresh = 0, read = 0, write = 0, output, thinking }: Counts) => ({
  input_tokens: fresh,
  cache_read_input_tokens: read,
  cache_creation_input_tokens: write,
  output_tokens: output,
  ...(thinking && { output_tokens_details: { thinking_tokens: thinking } }),
});
export const claudeMessage = (
  session: string,
  folder: string,
  time: number,
  id: string,
  counts: Counts,
  { model = "claude-test-1", ...more }: { model?: string; iterations?: unknown[] } = {},
) => ({
  type: "assistant",
  timestamp: iso(time),
  sessionId: session,
  cwd: folder,
  requestId: "req_" + id,
  message: {
    id: "msg_" + id,
    model,
    content: [{ type: "text", text: 'A made-up answer with "usage" in it.' }],
    usage: { ...claudeCounts(counts), ...more },
  },
});

type Total = [input: number, output: number, cached?: number, reasoning?: number];
const codexCounts = ([input, output, cached = 0, reasoning = 0]: Total) => ({
  input_tokens: input,
  cached_input_tokens: cached,
  output_tokens: output,
  reasoning_output_tokens: reasoning,
  total_tokens: input + output,
});
export const codex = {
  meta: (session: string, folder: string, time: number, more: object = {}) => ({
    timestamp: iso(time),
    type: "session_meta",
    payload: { id: session, cwd: folder, base_instructions: { text: "Made up." }, ...more },
  }),
  turn: (time: number, model = "gpt-test") => ({
    timestamp: iso(time),
    type: "turn_context",
    payload: { model, turn_id: "turn-" + time },
  }),
  total: (time: number, total: Total, last?: Total) => ({
    timestamp: iso(time),
    type: "event_msg",
    payload: {
      type: "token_count",
      info: {
        total_token_usage: codexCounts(total),
        ...(last && { last_token_usage: codexCounts(last) }),
      },
    },
  }),
  request: (time: number, id: string, usage: Total) => ({
    timestamp: iso(time),
    type: "token_usage_record",
    payload: { response_id: id, usage: codexCounts(usage) },
  }),
};
export const lines = (...items: unknown[]) => items.map((item) => JSON.stringify(item) + "\n").join("");

/** Sessions run in a terminal, in the folder `orbit`, around `now`. They use 10,182 tokens. */
export async function sessionLogsAt(root: string, orbit: string, now: number) {
  const projects = join(root, "claude", "projects");
  const sessions = join(root, "codex", "sessions");
  const archived = join(root, "codex", "archived_sessions");
  const minute = 60000;
  const old = now - 2 * 24 * 60 * minute;
  const first = { fresh: 10, write: 100, read: 1000 };
  // One message in three lines, whose output grows, and one that asked an advisor.
  const talk = (session: string) => [
    claudeMessage(session, orbit, old, "1", { ...first, output: 1 }),
    claudeMessage(session, orbit, old + 10, "1", { ...first, output: 50, thinking: 20 }),
    claudeMessage(session, orbit, old + 20, "1", { ...first, output: 50, thinking: 20 }),
    { type: "user", message: { content: 'Please say "usage" again.' } },
    claudeMessage(
      session,
      orbit,
      old + minute,
      "2",
      { fresh: 5, read: 1100, output: 30 },
      {
        iterations: [
          { type: "message", ...claudeCounts({ fresh: 5, read: 1100, output: 30 }) },
          {
            type: "advisor_message",
            model: "claude-advisor",
            ...claudeCounts({ fresh: 200, output: 40 }),
          },
        ],
      },
    ),
    claudeMessage(session, orbit, old + minute, "x", { output: 9 }, { model: "<synthetic>" }),
  ];
  const cx1 = lines(
    codex.meta("cx-1", orbit, old),
    codex.turn(old),
    codex.total(old + 1000, [1000, 100, 400, 40], [1000, 100, 400, 40]),
    codex.total(old + 1100, [1000, 100, 400, 40], [1000, 100, 400, 40]),
    codex.total(old + 9000, [2500, 250, 1400, 90], [1500, 150, 1000, 50]),
    codex.total(old + 9500, [2500, 250, 1400, 90], [0, 0]),
    codex.turn(old + 60 * minute),
    // Resumed in a new process, which counts from zero.
    codex.total(old + 61 * minute, [800, 80], [800, 80]),
  );
  const files: Record<string, string> = {
    // 1110 + 50, 1105 + 30, and the advisor's 200 + 40: 2,535.
    [join(projects, "orbit", "term-1.jsonl")]: lines(...talk("term-1")),
    // 300 + 60: 360.
    [join(projects, "orbit", "term-1", "subagents", "agent-1.jsonl")]: lines(
      claudeMessage("term-1", orbit, old, "s", { fresh: 300, output: 60 }, { model: "claude-small" }),
    ),
    // A fork: the copied messages, and 1207 + 20 of its own: 1,227.
    [join(projects, "orbit", "term-2.jsonl")]: lines(
      ...talk("term-2"),
      claudeMessage("term-2", orbit, now - 60 * minute, "3", { fresh: 7, read: 1200, output: 20 }),
    ),
    // 1000 + 100, 1500 + 150 and 800 + 80: 3,630. The archive holds a copy.
    [join(sessions, "2026", "01", "rollout-cx-1.jsonl")]: cx1,
    [join(archived, "rollout-cx-1.jsonl")]: cx1,
    // 500 + 50 and 700 + 70, the second without a total after it: 1,320.
    [join(sessions, "2026", "02", "rollout-cx-2.jsonl")]: lines(
      codex.meta("cx-2", root, old),
      codex.turn(old),
      codex.request(old + 1000, "r1", [500, 50]),
      codex.total(old + 1001, [500, 50], [500, 50]),
      codex.request(old + 9000, "r2", [700, 70]),
    ),
    // A subagent of cx-2 with a copy of its history, and 1000 + 110 of its own: 1,110.
    [join(sessions, "2026", "02", "rollout-cx-3.jsonl")]: lines(
      codex.meta("cx-3", root, old + 9100, {
        source: { subagent: { thread_spawn: { parent_thread_id: "cx-2" } } },
      }),
      codex.meta("cx-2", root, old + 9101),
      codex.turn(old + 9102),
      codex.request(old + 9103, "r1", [500, 50]),
      codex.total(old + 9104, [500, 50], [500, 50]),
      codex.turn(old + 9200),
      codex.total(old + 20000, [1500, 160], [1000, 110]),
    ),
  };
  await Promise.all(
    [
      join(projects, "orbit", "term-1", "subagents"),
      join(sessions, "2026", "01"),
      join(sessions, "2026", "02"),
      archived,
    ].map((folder) => mkdir(folder, { recursive: true })),
  );
  await Promise.all(Object.entries(files).map(([path, content]) => Bun.write(path, content)));
  return { claude: [projects], codex: [sessions, archived] } satisfies LogFolders;
}
/** 2,535 + 360 + 1,227 and 3,630 + 1,320 + 1,110. */
export const logTotals = { claude: 4122, codex: 6060, all: 10182 };
