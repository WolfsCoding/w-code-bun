// Made-up Claude Code and Codex conversations, in the form their CLIs save them.
import { mkdir, utimes } from "node:fs/promises";
import { join } from "node:path";
import type { SessionHomes } from "../../packages/host/threads/savedSessions";

export const ids = {
  search: "11111111-1111-4111-8111-111111111111",
  sidechain: "22222222-2222-4222-8222-222222222222",
  gone: "33333333-3333-4333-8333-333333333333",
  tests: "44444444-4444-4444-8444-444444444444",
  branched: "55555555-5555-4555-8555-555555555555",
  helper: "66666666-6666-4666-8666-666666666666",
};
const jsonl = (records: unknown[]) => records.map((record) => JSON.stringify(record) + "\n").join("");
const at = (minute: number) => new Date(Date.UTC(2026, 10, 3, 9, minute)).toISOString();

type Line = Record<string, unknown> & { type: string; minute?: number };
/** Every line follows the one before it unless it names its parent. */
export function claudeFile(cwd: string, lines: Line[]) {
  let last: string | null = null;
  return jsonl(
    lines.map(({ minute = 0, ...line }, index) => {
      const record = { parentUuid: last, uuid: "u" + index, timestamp: at(minute), cwd, ...line };
      last = record.uuid;
      return record;
    }),
  );
}
export const codexFile = (records: { type: string; payload: unknown }[]) =>
  jsonl(records.map((record, index) => ({ timestamp: at(index), ordinal: index, ...record })));
export const said = (role: "user" | "assistant", text: string, more: object = {}) => ({
  type: "response_item",
  payload: {
    type: "message",
    role,
    content: [{ type: role === "user" ? "input_text" : "output_text", text }],
    ...more,
  },
});
export const tokens = (input: number, output: number) => ({
  type: "event_msg",
  payload: {
    type: "token_count",
    info: { total_token_usage: { input_tokens: input, output_tokens: output } },
  },
});

export async function savedConversations(base: string, folder: string, other: string) {
  const homes: SessionHomes = { claude: join(base, "claude"), codex: join(base, "codex") };
  const day = join(homes.codex, "sessions/2026/11/03");
  await mkdir(day, { recursive: true });
  const claude = (id: string) => join(homes.claude, "projects", id[0], id + ".jsonl");
  const codex = (id: string) => join(day, `rollout-2026-11-03T09-00-00-${id}.jsonl`);
  const tool = { type: "tool_use", id: "t1", name: "Edit", input: { file_path: "src/search.ts" } };
  const main = codexFile([
    { type: "session_meta", payload: { id: ids.tests, cwd: other, source: "cli" } },
    said("user", "<environment_context>\n  <cwd>x</cwd>\n</environment_context>"),
    { type: "turn_context", payload: { model: "gpt-6.3-astra" } },
    said("user", "Why do the launch tests fail?"),
    said("assistant", "I will run them first.", { phase: "commentary" }),
    {
      type: "response_item",
      payload: {
        type: "function_call",
        name: "exec_command",
        call_id: "c1",
        arguments: '{"cmd":"bun test lib"}',
      },
    },
    said("assistant", "The launch window is **3** in the code and 5 in the test."),
    tokens(900, 90),
  ]);
  const files: [path: string, text: string, age: number][] = [
    [
      claude(ids.search),
      claudeFile(folder, [
        { type: "user", isMeta: true, message: { content: "Caveat: ignore this" } },
        { type: "user", minute: 1, message: { content: "Make search ignore case" } },
        {
          type: "assistant",
          minute: 2,
          message: { model: "claude-opus-5-5", content: [{ type: "text", text: "Let me change it." }] },
        },
        { type: "assistant", minute: 2, message: { model: "claude-opus-5-5", content: [tool] } },
        {
          type: "user",
          minute: 3,
          message: { content: [{ type: "tool_result", tool_use_id: "t1", content: "secret output" }] },
        },
        {
          type: "assistant",
          minute: 4,
          message: {
            model: "claude-opus-5-5",
            content: [{ type: "text", text: "Search now ignores case." }],
          },
        },
        { type: "user", minute: 5, message: { content: "Taken back by a rewind" } },
        {
          type: "assistant",
          minute: 5,
          message: { content: [{ type: "text", text: "Reply to what was taken back" }] },
        },
        {
          type: "user",
          minute: 6,
          parentUuid: "u5",
          message: {
            content: [
              { type: "text", text: "<system-reminder>\nnoise\n</system-reminder>" },
              { type: "text", text: "Does it match tags too?" },
            ],
          },
        },
        {
          type: "assistant",
          minute: 7,
          message: { model: "<synthetic>", content: [{ type: "text", text: "Yes, tags match too." }] },
        },
      ]) + jsonl([{ type: "ai-title", aiTitle: "Case-insensitive project search" }]),
      1,
    ],
    [
      claude(ids.sidechain),
      claudeFile(folder, [{ type: "user", isSidechain: true, message: { content: "Subagent work" } }]),
      2,
    ],
    [
      claude(ids.gone),
      claudeFile(join(base, "deleted-project"), [
        { type: "user", message: { content: "Plan the old release" } },
        { type: "assistant", message: { content: [{ type: "text", text: "Here is a plan." }] } },
      ]),
      50,
    ],
    [codex(ids.tests), main, 3],
    [
      codex(ids.branched),
      codexFile([
        {
          type: "session_meta",
          payload: {
            id: ids.branched,
            cwd: other,
            source: "exec",
            history_base: { thread_id: ids.tests, end_byte_offset: Buffer.byteLength(main) },
          },
        },
        said("user", "Fix the code instead"),
        said("assistant", "The launch window is 5 now."),
        tokens(1500, 130),
      ]),
      4,
    ],
    [
      codex(ids.helper),
      codexFile([
        {
          type: "session_meta",
          payload: { id: ids.helper, cwd: other, source: { subagent: { other: "x" } } },
        },
        said("user", "Helper work"),
      ]),
      5,
    ],
  ];
  const now = Date.now();
  for (const [path, text, age] of files) {
    await Bun.write(path, text);
    const time = new Date(now - age * 3_600_000);
    await utimes(path, time, time);
  }
  await Bun.write(
    join(homes.codex, "session_index.jsonl"),
    jsonl([
      { id: ids.tests, thread_name: "Old name" },
      { id: ids.tests, thread_name: "Fix launch tests" },
    ]),
  );
  return homes;
}
