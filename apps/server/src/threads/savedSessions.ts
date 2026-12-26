// The parsing rules follow T3 Code's AgentSessionScanner. Everything here only reads.
import { realpathSync } from "node:fs";
import { open, readdir, stat } from "node:fs/promises";
import { homedir } from "node:os";
import { isAbsolute, join } from "node:path";
import { claudeStep, type ToolStep } from "@w-code/agents/activity";
import { codexUsage } from "@w-code/agents/usage";
import type { Message, Project, SavedConversation, SavedSession, TokenUsage } from "@w-code/contracts";
import { appendReplyText, appendSteer, titleSeed } from "@w-code/contracts/transcript";

type Provider = SavedSession["provider"];
export type SessionHomes = Record<Provider, string>;
type Block = Parameters<typeof claudeStep>[0] & { text?: string };
type ClaudeRecord = {
  type?: string;
  uuid?: string;
  parentUuid?: string | null;
  logicalParentUuid?: string | null;
  isSidechain?: boolean;
  isMeta?: boolean;
  isCompactSummary?: boolean;
  timestamp?: string;
  cwd?: string;
  customTitle?: string;
  aiTitle?: string;
  message?: { model?: string; content?: string | Block[] };
  attachment?: { type?: string; commandMode?: string; isMeta?: boolean; prompt?: string | Block[] };
};
type CodexRecord = {
  type?: string;
  timestamp?: string;
  payload?: {
    type?: string;
    id?: string;
    cwd?: string;
    source?: unknown;
    history_base?: { thread_id?: string; end_byte_offset?: number };
    model?: string;
    role?: string;
    phase?: string;
    content?: { text?: string }[];
    name?: string;
    call_id?: string;
    arguments?: string;
    input?: string;
    action?: { command?: string[]; query?: string };
    num_turns?: number;
    info?: { total_token_usage?: Record<string, unknown> };
  };
};
/** Codex goes on in another file after a rewind. `part` is the ID that one has besides the session's. */
type SessionFile = { provider: Provider; id: string; part?: string; path: string; updated: number };

const LISTED = 500;
const HEAD = 128 * 1024;
const TAIL = 64 * 1024;
const LARGEST = 256 * 1024 * 1024;
const MESSAGES = 400;
// Threads are saved with their project in one request, which has a size limit.
const CHARACTERS = 400_000;

export const sessionHomes = (): SessionHomes => ({
  claude: process.env.CLAUDE_CONFIG_DIR?.trim() || join(homedir(), ".claude"),
  codex: process.env.CODEX_HOME?.trim() || join(homedir(), ".codex"),
});

const uuid = "[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}";
const names = {
  claude: RegExp(`^(${uuid})\\.jsonl$`, "i"),
  codex: RegExp(`^rollout-.*-(${uuid})(?:_(${uuid}))?\\.jsonl(?:\\.zst)?$`, "i"),
};

async function sessionFiles(provider: Provider, folder: string, depth: number): Promise<SessionFile[]> {
  const entries = await readdir(folder, { withFileTypes: true }).catch(() => []);
  const found = await Promise.all(
    entries.map(async (entry): Promise<SessionFile[]> => {
      const path = join(folder, entry.name);
      if (entry.isDirectory()) return depth ? sessionFiles(provider, path, depth - 1) : [];
      const [, id, part] = (!depth && entry.isFile() && names[provider].exec(entry.name)) || [];
      if (!id) return [];
      const details = await stat(path).catch(() => undefined);
      return details ? [{ provider, id, part, path, updated: Math.round(details.mtimeMs) }] : [];
    }),
  );
  return found.flat();
}

/** The newest first. The names of Codex's files sort in the order it made them. */
async function allFiles(provider: Provider, home: string, archived = false) {
  const files = await (provider === "claude"
    ? sessionFiles(provider, join(home, "projects"), 1)
    : sessionFiles(provider, join(home, "sessions"), 3));
  if (archived && provider === "codex")
    files.push(...(await sessionFiles(provider, join(home, "archived_sessions"), 0)));
  return files.sort((a, b) => b.updated - a.updated || (a.path < b.path ? 1 : -1));
}

function parse<T>(text: string): T[] {
  return text.split("\n").flatMap((line) => {
    try {
      const value: unknown = JSON.parse(line);
      return value && typeof value === "object" ? [value as T] : [];
    } catch {
      return [];
    }
  });
}

async function contents(path: string) {
  if ((await stat(path)).size > LARGEST) throw Error("This conversation is too large to import.");
  const bytes = await Bun.file(path).bytes();
  return path.endsWith(".zst") ? Bun.zstdDecompress(bytes) : Buffer.from(bytes.buffer);
}

/** The start of a file, and its end when `tail` asks for it. Lines cut in half do not parse. */
async function ends(path: string, head: number, tail: number) {
  if (path.endsWith(".zst")) return (await contents(path)).toString("utf8", 0, head);
  const file = await open(path, "r");
  try {
    const { size } = await file.stat();
    const read = async (length: number, position: number) => {
      const { buffer, bytesRead } = await file.read(Buffer.alloc(length), 0, length, position);
      return buffer.toString("utf8", 0, bytesRead);
    };
    const start = await read(Math.min(head, size), 0);
    const from = Math.max(head, size - tail);
    return tail && from < size ? start + "\n" + (await read(size - from, from)) : start;
  } finally {
    await file.close();
  }
}

const words = (content: string | { text?: string }[] | undefined) =>
  typeof content === "string"
    ? content
    : (content ?? [])
        .map((block) => block.text)
        .filter((text) => typeof text === "string")
        .join("\n");

/** What the user typed, without what Claude Code and its editors add to it. */
function claudePrompt(content: string | Block[] | undefined) {
  const text = words(content);
  const command = /<command-name>\s*([^<]*?)\s*<\/command-name>/.exec(text)?.[1];
  if (command) {
    const typed = /<command-args>([\s\S]*?)<\/command-args>/.exec(text)?.[1].trim();
    return command === "/clear" ? "" : [command, typed].filter(Boolean).join(" ");
  }
  return text
    .replace(
      /<(system-reminder|ide_opened_file|ide_selection|local-command-[a-z]+|bash-stdout|bash-stderr|task-notification)>[\s\S]*?<\/\1>/g,
      "",
    )
    .replace(/<bash-input>([\s\S]*?)<\/bash-input>/g, "!$1")
    .replace(/^\[Request interrupted by user[^\]]*\]$/, "")
    .trim();
}
const isClaudePrompt = (record: ClaudeRecord) =>
  record.type === "user" &&
  !record.isMeta &&
  !record.isCompactSummary &&
  !(
    Array.isArray(record.message?.content) &&
    record.message.content.some((block) => block.type === "tool_result")
  );

const codexContext =
  /^(?:\s*(?:<(recommended_plugins|environment_context|user_instructions|INSTRUCTIONS|in-app-browser-context|external_codex_apps_open_page|image|user_action|skill|turn_aborted|subagent_notification|user_shell_command)(?:\s[^>]*)?>[\s\S]*?<\/\1>|# AGENTS\.md instructions\b[^\n]*|# Context from my IDE setup:[\s\S]*?(?=## My request for Codex:)|## My request for Codex:|Codex could not read the local image at `[^`\n]*`:[^\n]*))+/;
/** What the user typed, without the setup Codex records as user messages. */
const codexPrompt = (record: CodexRecord) =>
  record.type === "response_item" && record.payload?.type === "message" && record.payload.role === "user"
    ? words(record.payload.content).replace(codexContext, "").trim()
    : "";

function transcript() {
  let messages: Message[] = [];
  let reply: Message | undefined;
  function open(time?: number) {
    if (!reply) messages.push((reply = { role: "assistant", text: "", createdAt: time }));
    if (time) reply.finishedAt = time;
    return reply;
  }
  return {
    prompt(text: string, time?: number) {
      reply = undefined;
      messages.push({ role: "user", text, createdAt: time });
    },
    steer(text: string, time?: number) {
      if (reply) Object.assign(reply, appendSteer(reply, text));
      else this.prompt(text, time);
    },
    text(value: string, time?: number, commentary?: boolean) {
      if (!value.trim()) return;
      const target = open(time);
      const event = { type: "text" as const, value, startsMessage: true as const };
      Object.assign(target, appendReplyText(target, commentary ? { ...event, commentary } : event));
    },
    step({ output: _, ...step }: ToolStep, time?: number) {
      const steps = (open(time).steps ??= []);
      const known = steps.findIndex((item) => item.id === step.id);
      if (known < 0) steps.push(step);
      else steps[known] = step;
    },
    /** Takes back the last turns. */
    rollBack(turns: number) {
      for (; turns > 0 && messages.length; turns--)
        messages = messages.slice(
          0,
          Math.max(
            0,
            messages.findLastIndex((message) => message.role === "user"),
          ),
        );
      reply = undefined;
    },
    finish() {
      for (const message of messages)
        for (const step of message.steps ?? [])
          if (step.status === "running") step.status = "interrupted";
      const first = messages.slice(0, 1);
      let room = CHARACTERS;
      let start = messages.length;
      while (start > 1 && messages.length - start < MESSAGES - 1) {
        room -= JSON.stringify(messages[start - 1]).length;
        if (room < 0) break;
        start--;
      }
      return { messages: [...first, ...messages.slice(start)], omitted: Math.max(0, start - 1) };
    },
  };
}

const timeOf = (record: { timestamp?: string }) => Date.parse(record.timestamp ?? "") || undefined;

/**
 * The records of the conversation as it stands. A rewind in Claude Code leaves the messages it
 * took back in the file, on a branch that the last message does not lead to.
 */
function currentBranch(records: ClaudeRecord[]) {
  const byId = new Map(records.flatMap((record, index) => (record.uuid ? [[record.uuid, index]] : [])));
  const kept = new Set<number>();
  let from = 0;
  let at = records.findLastIndex((record) => record.uuid);
  while (at >= 0 && !kept.has(at)) {
    kept.add(at);
    const parent = records[at].parentUuid ?? records[at].logicalParentUuid;
    if (!parent) break;
    const next = byId.get(parent);
    // The rest of the chain is not in this file. Nothing says which earlier messages were taken back.
    if (next === undefined) from = at;
    at = next ?? -1;
  }
  const dropped = new Set<string>();
  return records.filter((record, index) => {
    if (index < from || !record.uuid) return true;
    const parent = record.parentUuid ?? record.logicalParentUuid;
    if (!(parent && dropped.has(parent)) && (kept.has(index) || !isClaudePrompt(record))) return true;
    dropped.add(record.uuid);
    return false;
  });
}

function claudeConversation(records: ClaudeRecord[]) {
  const result = transcript();
  const tools = new Map<string, ToolStep>();
  let model = "";
  for (const record of currentBranch(records.filter((item) => !item.isSidechain))) {
    const time = timeOf(record);
    const { attachment, message } = record;
    if (record.type === "attachment") {
      if (
        attachment?.type !== "queued_command" ||
        attachment.commandMode !== "prompt" ||
        attachment.isMeta
      )
        continue;
      const text = claudePrompt(attachment.prompt);
      if (text) result.steer(text, time);
    } else if (isClaudePrompt(record)) {
      const text = claudePrompt(message?.content);
      if (text) result.prompt(text, time);
    } else if (record.type === "user" || record.type === "assistant") {
      if (record.type === "assistant" && message?.model && message.model !== "<synthetic>")
        model = message.model;
      if (!Array.isArray(message?.content)) continue;
      for (const block of message.content) {
        if (record.type === "assistant" && block.type === "text") result.text(block.text ?? "", time);
        const step = claudeStep(block, tools);
        if (step) result.step(step, time);
      }
    }
  }
  return { model, ...result.finish() };
}

function codexTool(payload: NonNullable<CodexRecord["payload"]>): ToolStep | undefined {
  const id = payload.call_id ?? payload.id;
  if (!id) return;
  const step = { id, status: "completed" as const };
  const command = (value: unknown) =>
    Array.isArray(value) ? value.join(" ") : typeof value === "string" ? value : undefined;
  if (payload.type === "local_shell_call")
    return { ...step, name: "Command", detail: command(payload.action?.command) };
  if (payload.type === "web_search_call")
    return { ...step, name: "Search", detail: payload.action?.query };
  if (payload.type !== "function_call" && payload.type !== "custom_tool_call") return;
  const input = payload.arguments ?? payload.input ?? "";
  if (payload.name === "apply_patch") {
    const changes = [...input.matchAll(/\*\*\* (Add|Update|Delete) File: ([^\n\\"]+)/g)].map(
      ([, kind, path]) => ({ kind: kind.toLowerCase(), path: path.trim() }),
    );
    return { ...step, name: "Edit", detail: changes.map((change) => change.path).join(", "), changes };
  }
  const [args] = parse<{ command?: unknown; cmd?: unknown }>(input.replaceAll("\n", " "));
  const detail = command(args?.command ?? args?.cmd);
  return {
    ...step,
    name: detail ? "Command" : (payload.name ?? "Tool"),
    detail: detail?.slice(0, 12000),
  };
}

function codexConversation(records: CodexRecord[]) {
  const result = transcript();
  let model = "";
  let total: TokenUsage | undefined;
  for (const record of records) {
    const { payload } = record;
    const time = timeOf(record);
    if (!payload) continue;
    if (record.type === "turn_context") model = payload.model ?? model;
    if (record.type === "event_msg") {
      if (payload.type === "token_count") total = codexUsage(payload.info?.total_token_usage) ?? total;
      if (payload.type === "thread_rolled_back") result.rollBack(payload.num_turns ?? 0);
    }
    if (record.type !== "response_item") continue;
    const prompt = codexPrompt(record);
    if (prompt) result.prompt(prompt, time);
    else if (payload.type === "message" && payload.role === "assistant")
      result.text(words(payload.content), time, payload.phase === "commentary");
    else {
      const step = codexTool(payload);
      if (step) result.step(step, time);
    }
  }
  return { model, total, ...result.finish() };
}

/** Reads the conversations Claude Code and Codex keep in their own folders. */
export function savedSessions(homes: SessionHomes) {
  async function codexNames() {
    const path = join(homes.codex, "session_index.jsonl");
    const text = await Bun.file(path)
      .text()
      .catch(() => "");
    const entries = parse<{ id?: string; thread_name?: string }>(text);
    return new Map(
      entries.flatMap(({ id, thread_name }) =>
        id && thread_name?.trim() ? [[id, thread_name.trim()]] : [],
      ),
    );
  }
  async function describe(file: SessionFile, renamed: Map<string, string>) {
    // Instructions and tools can fill the start of a file, so a second read goes further.
    for (const head of [HEAD, HEAD * 16]) {
      const text = await ends(file.path, head, file.provider === "claude" ? TAIL : 0);
      let folder: string | undefined;
      let title: string | undefined;
      if (file.provider === "claude") {
        const records = parse<ClaudeRecord>(text);
        if (records.some((record) => record.isSidechain)) return;
        folder = records.find((record) => record.cwd)?.cwd;
        const prompt = records
          .filter(isClaudePrompt)
          .map((record) => claudePrompt(record.message?.content));
        title =
          records.findLast((record) => record.customTitle)?.customTitle ??
          records.findLast((record) => record.aiTitle)?.aiTitle ??
          prompt.find(Boolean);
      } else {
        const records = parse<CodexRecord>(text);
        const meta = records.find((record) => record.type === "session_meta")?.payload;
        if (meta?.source && typeof meta.source === "object" && "subagent" in meta.source) return;
        folder = meta?.cwd;
        title = renamed.get(file.id) ?? records.map(codexPrompt).find(Boolean);
      }
      if (folder && isAbsolute(folder) && title)
        return {
          provider: file.provider,
          id: file.id,
          title: titleSeed(title),
          folder,
          updated: file.updated,
        };
    }
  }
  /** A session that Codex branched off or rewound points at the start in another file. */
  async function codexRecords(
    file: SessionFile | undefined,
    files: SessionFile[],
    end?: number,
    depth = 0,
  ) {
    if (!file || depth > 20) throw Error("Part of this conversation is missing.");
    const data = await contents(file.path);
    const records = parse<CodexRecord>(data.toString("utf8", 0, end ?? data.length));
    const base = records.find((record) => record.type === "session_meta")?.payload?.history_base;
    if (!base?.thread_id) return records;
    const before: CodexRecord[] = await codexRecords(
      files.find(({ id, part = id }) => part === base.thread_id),
      files,
      base.end_byte_offset,
      depth + 1,
    );
    return [...before, ...records];
  }
  return {
    /** The newest conversations, without the sessions in `known`. */
    async list(known: Set<string>): Promise<SavedSession[]> {
      const renamed = await codexNames();
      const lists = await Promise.all(
        (["claude", "codex"] as const).map(async (provider) => {
          const newest = new Map<string, SessionFile>();
          for (const file of await allFiles(provider, homes[provider])) {
            const { updated } = newest.get(file.id) ?? file;
            // The start of a rewound session is in its first file.
            if (!newest.has(file.id) || !file.part) newest.set(file.id, { ...file, updated });
          }
          const files = [...newest.values()].filter((file) => !known.has(file.id)).slice(0, LISTED);
          const found: SavedSession[] = [];
          async function next() {
            for (let file = files.shift(); file; file = files.shift()) {
              const session = await describe(file, renamed).catch(() => undefined);
              if (session) found.push(session);
            }
          }
          await Promise.all(Array.from({ length: 8 }, next));
          return found;
        }),
      );
      return lists.flat().sort((a, b) => b.updated - a.updated);
    },
    async read(provider: Provider, id: string): Promise<SavedConversation & { total?: TokenUsage }> {
      const files = await allFiles(provider, homes[provider], true);
      const file = files.find((file) => file.id === id);
      if (!file) throw Error("This conversation is no longer saved.");
      const conversation =
        provider === "claude"
          ? claudeConversation(parse<ClaudeRecord>((await contents(file.path)).toString()))
          : codexConversation(await codexRecords(file, files));
      if (!conversation.messages.length) throw Error("This conversation has no messages.");
      return conversation;
    },
  };
}

/**
 * Where each conversation continues: the listed project or worktree that is its folder. Folders
 * are compared as the disk names them, since a CLI records the path it was started with.
 */
export async function locate(
  sessions: SavedSession[],
  projects: Project[],
  worktreesOf: (root: string) => Promise<string[]>,
): Promise<SavedSession[]> {
  const real = async (path: string) => {
    try {
      const root = realpathSync.native(path);
      return (await stat(root)).isDirectory() ? root : undefined;
    } catch {
      return undefined;
    }
  };
  const homes = new Map<string, NonNullable<SavedSession["home"]>>();
  await Promise.all(
    projects.map(async (project) => {
      for (const worktree of await worktreesOf(project.root).catch(() => []))
        if (!homes.has(worktree)) homes.set(worktree, { project: project.id, worktree });
    }),
  );
  for (const project of projects) homes.set(project.root, { project: project.id });
  const folders = new Map(
    await Promise.all(
      [...new Set(sessions.map((session) => session.folder))].map(
        async (folder) => [folder, await real(folder)] as const,
      ),
    ),
  );
  return sessions.map((session) => {
    const folder = folders.get(session.folder);
    if (!folder) return { ...session, missing: true };
    return { ...session, folder, home: homes.get(folder) };
  });
}
