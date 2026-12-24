import { homedir } from "node:os";
import { join } from "node:path";
import type { Provider } from "./providers";
import { addUsage, claudeUsage, codexUsage, type TokenUsage } from "./usage";

/** The providers whose CLIs keep logs that say what a session used. */
export type LogProvider = Extract<Provider, "claude" | "codex">;
/** The folders the CLIs keep their session logs in. They are only ever read. */
export type LogFolders = Record<LogProvider, string[]>;
/** `homes` are the folders of accounts that have one of their own. */
export function logFolders(homes: { provider: Provider; home: string }[]): LogFolders {
  const { CLAUDE_CONFIG_DIR, CODEX_HOME } = process.env;
  const all = (provider: LogProvider, first: string) => [
    ...new Set([first, ...homes.filter((item) => item.provider === provider).map(({ home }) => home)]),
  ];
  return {
    claude: all("claude", CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude")).map((home) =>
      join(home, "projects"),
    ),
    codex: all("codex", CODEX_HOME?.trim() || join(homedir(), ".codex")).flatMap((home) => [
      join(home, "sessions"),
      join(home, "archived_sessions"),
    ]),
  };
}

/** What one request to the provider used. A copy of it, in the same or another file, has its key. */
export type LogUsage = {
  key: string;
  session: string;
  /** Codex only: the session that started this one for a subagent. */
  parent?: string;
  folder: string;
  model: string;
  time: number;
  usage: TokenUsage;
};
/** What reading on needs to know of the lines before. It is saved as JSON. */
export type LogState = {
  session?: string;
  parent?: string;
  folder?: string;
  model?: string;
  /** Codex's running total as last reported, and when. */
  total?: TokenUsage;
  at?: number;
  /** This turn names each of its requests, so its totals add nothing. */
  named?: boolean;
  /** The time of the last line a fork copied from its parent, while it still copies. */
  copied?: number;
};
type Json = Record<string, unknown>;
const record = (value: unknown): Json =>
  value && typeof value === "object" && !Array.isArray(value) ? (value as Json) : {};
const text = (value: unknown) => (typeof value === "string" ? value : "");

// Follows parseClaudeRecord in T3 Code's claudeUsage.ts. Claude Code writes a line for every
// block of a message, each with the usage as known by then, so the largest one counts.
function claudeLine(line: Json): LogUsage[] {
  const message = record(line.message);
  const time = Date.parse(text(line.timestamp));
  const model = text(message.model);
  // "<synthetic>" marks a message the CLI made up itself.
  if (line.type !== "assistant" || !model || model === "<synthetic>" || Number.isNaN(time)) return [];
  const raw = record(message.usage);
  const id = text(message.id) + ":" + text(line.requestId);
  const at = { session: text(line.sessionId), folder: text(line.cwd), time };
  const key = id === ":" ? text(line.uuid) || JSON.stringify([at, raw]) : id;
  const found: LogUsage[] = [];
  function add(counts: Json, name: string, suffix = "") {
    const usage = claudeUsage(counts);
    const thinking = record(counts.output_tokens_details).thinking_tokens;
    if (!usage || !(usage.input + usage.output)) return;
    if (typeof thinking === "number" && thinking > 0) usage.reasoning = Math.min(thinking, usage.output);
    found.push({ ...at, key: "claude:" + key + suffix, model: name, usage });
  }
  add(raw, model);
  // The advisor is another model, and the message's own usage leaves it out.
  for (const [index, item] of (Array.isArray(raw.iterations) ? raw.iterations : []).entries()) {
    const step = record(item);
    if (step.type === "advisor_message" && text(step.model))
      add(step, text(step.model), ":advisor:" + index);
  }
  return found;
}

const parts = ["input", "output", "cachedInput", "cacheWrite", "reasoning"] as const;
const same = (a: TokenUsage, b: TokenUsage) => parts.every((part) => (a[part] ?? 0) === (b[part] ?? 0));
const lower = (a: TokenUsage, b: TokenUsage) => parts.some((part) => (a[part] ?? 0) < (b[part] ?? 0));
function difference(total: TokenUsage, before: TokenUsage): TokenUsage {
  const spent = { ...total };
  for (const part of parts) if (total[part]) spent[part] = total[part] - (before[part] ?? 0);
  return spent;
}
// A fork copies its parent's history in one burst, with new times. Its own first request takes
// longer than this.
const BURST = 1000;

// Follows parseCodexRecord in T3 Code's codexUsage.ts.
function codexLine(line: Json, state: LogState): LogUsage[] {
  const payload = record(line.payload);
  const time = Date.parse(text(line.timestamp));
  if (line.type === "session_meta") {
    // Later ones are copied from the sessions this one was forked from.
    if (state.session !== undefined) return [];
    state.session = text(payload.id) || text(payload.session_id);
    state.folder = text(payload.cwd);
    const spawn = record(record(record(payload.source).subagent).thread_spawn);
    if (text(spawn.parent_thread_id)) state.parent = text(spawn.parent_thread_id);
    if ((state.parent || text(payload.forked_from_id)) && !Number.isNaN(time)) state.copied = time;
    return [];
  }
  if (line.type === "turn_context") {
    state.model = text(payload.model) || state.model;
    state.named = false;
    return [];
  }
  const named = line.type === "token_usage_record";
  if ((!named && payload.type !== "token_count") || Number.isNaN(time)) return [];
  const info = record(payload.info);
  const last = codexUsage(record(named ? payload.usage : info.last_token_usage));
  const total = codexUsage(record(info.total_token_usage));
  const id = text(payload.response_id);
  // Without an ID its tokens are only counted once a total includes them.
  if (named && (!id || !last)) return [];
  if (state.copied !== undefined) {
    if (time - state.copied < BURST) {
      state.copied = time;
      if (total) Object.assign(state, { total, at: time });
      return [];
    }
    delete state.copied;
  }
  const found = (key: string, usage: TokenUsage): LogUsage[] =>
    usage.input + usage.output
      ? [
          {
            key: "codex:" + state.session + ":" + key,
            session: state.session ?? "",
            ...(state.parent && { parent: state.parent }),
            folder: state.folder ?? "",
            model: text(payload.model) || (state.model ?? ""),
            time,
            usage,
          },
        ]
      : [];
  if (named) {
    state.named = true;
    state.total = state.total ? addUsage(state.total, last!) : last!;
    state.at = Math.max(state.at ?? 0, time);
    return found(id, last!);
  }
  const before = state.total;
  const earlier = time <= (state.at ?? 0);
  if (!total) {
    if (!last || state.named) return [];
    state.total = before ? addUsage(before, last) : last;
    state.at = time;
    return found(time + ":" + last.input + ":" + last.output, last);
  }
  // An old total that is written again. The count goes on from the newer one.
  if (before && !state.named && earlier && lower(total, before) && total.input + total.output) return [];
  state.total = total;
  state.at = Math.max(state.at ?? 0, time);
  // No tokens in the last request: the line only reports the size of the context.
  if (state.named || (before && same(total, before)) || (last && !(last.input + last.output))) return [];
  // A total can start above zero in a fork and start over in a resumed session. Then only the
  // last request is known to be this session's.
  const spent = before && !lower(total, before) ? difference(total, before) : (last ?? total);
  return found(time + ":" + total.input + ":" + total.output, spent);
}

/** Reads one line. `state` belongs to the file and changes with its lines. */
export const logLine: Record<LogProvider, (line: unknown, state: LogState) => LogUsage[]> = {
  claude: (line) => claudeLine(record(line)),
  codex: (line, state) => codexLine(record(line), state),
};
/** Lines without any of these say nothing about usage and need no parsing. */
export const logMarkers: Record<LogProvider, string[]> = {
  claude: ['"usage"'],
  codex: ['"token_count"', '"token_usage_record"', '"turn_context"', '"session_meta"'],
};
