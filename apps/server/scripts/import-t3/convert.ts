import { createHash } from "node:crypto";
import type { ToolStep } from "@w-code/agents";
import { clip, tasksOf, type Asked, type Change } from "@w-code/agents/activity";
import { codexCounts } from "@w-code/agents/lineCounts";
import { claudePatches, type StepFile, type StepPatches } from "@w-code/agents/stepPatches";
import type { Attachment, Message, Thread } from "@w-code/contracts";
import { htmlRenderName } from "@w-code/contracts/frame";
import { sendToUserName } from "@w-code/contracts/sent";
import {
  appendReplyText,
  appendSteer,
  completedText,
  CONTINUE_PROMPT,
  type ReplyText,
} from "@w-code/contracts/transcript";
import { textPatch } from "@w-code/workspace/textPatch";

/** The parts of T3 Code's records that the import reads. They come from its database as JSON. */
export type Item = {
  id: string;
  runId: string | null;
  type: string;
  status: string;
  title?: string | null;
  startedAt: string;
  completedAt?: string | null;
  nativeItemRef?: { nativeId: string } | null;
  text?: string;
  inputIntent?: string;
  messageId?: string;
  senderThreadId?: string | null;
  attachments?: { id: string; name: string; mimeType: string; sizeBytes: number }[];
  toolName?: string;
  input?: unknown;
  output?: unknown;
  exitCode?: number;
  fileName?: string;
  diffStr?: string;
  changes?: { operation: string; path: string }[];
  operation?: string;
  patterns?: string[];
  results?: { url?: string; title?: string; snippet?: string }[];
  prompt?: string;
  result?: string | null;
  questions?: { id: string; question: string }[];
  questionAnswer?: { answers: Record<string, string | string[]> } | null;
  steps?: { text: string; status: string }[];
  failure?: { class: string; message: string; resetAt?: string | null };
  message?: string;
  summary?: string;
  source?: { kind: string };
  label?: string;
};
export type Selection = {
  instanceId: string;
  model: string;
  options?: { id: string; value: unknown }[];
};
export type Run = {
  id: string;
  status: string;
  requestedAt: string;
  startedAt?: string | null;
  completedAt?: string | null;
  modelSelection: Selection;
};
export type ThreadRecord = {
  id: string;
  title: string;
  modelSelection: Selection;
  runtimeMode: string;
  branch?: string | null;
  lineage: { parentThreadId: string | null };
  group?: { id: string; name: string } | null;
  issues?: { host: string; scope: string; key: string; url: string; title: string }[];
  createdAt: string;
  archivedAt?: string | null;
  settledOverride?: string | null;
  settledAt?: string | null;
  snoozedUntil?: string | null;
  lastVisitedAt?: string | null;
};
type Context = {
  titleOf: (thread: string) => string | undefined;
  /** Copies an attached file and tells where it went. Nothing when T3 Code no longer has it. */
  attach: (file: {
    id: string;
    name: string;
    mimeType: string;
    sizeBytes: number;
  }) => Attachment | undefined;
};
export type Turn = {
  id: string;
  messages: Message[];
  started: number;
  status: "completed" | "failed" | "interrupted";
  userText: string;
  patches: StepPatches[];
  frames: { id: string; html: string }[];
};

const uuid = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/;
/** The same ID for the same record each time, so a second import finds what the first one made. */
export function idOf(id: string) {
  if (RegExp(`^(mcp:)?${uuid.source}$`).test(id)) return id.replace("mcp:", "");
  const hex = createHash("sha256").update(id).digest("hex");
  return [
    hex.slice(0, 8),
    hex.slice(8, 12),
    "8" + hex.slice(13, 16),
    "8" + hex.slice(17, 20),
    hex.slice(20, 32),
  ].join("-");
}
const time = (value: string | null | undefined) => (value ? Date.parse(value) : undefined);
export const providerOf = ({ instanceId }: Selection) =>
  instanceId === "claudeAgent" ? "claude" : "codex";
const optionOf = ({ options = [] }: Selection, ...ids: string[]) =>
  options.find(({ id }) => ids.includes(id))?.value;
const ranOn = (selection: Selection) =>
  ({ provider: providerOf(selection), model: selection.model }) as const;

/** Links that only T3 Code can follow become what they were called. */
const plain = (text: string) =>
  text
    .replace(/!\[([^\]]*)\]\(t3-context:[^)]*\)/g, "[$1]")
    .replace(/\[([^\]]*)\]\(t3-(?:context|thread):[^)]*\)/g, "$1");

const isObject = (value: unknown): value is Record<string, unknown> =>
  !!value && typeof value === "object" && !Array.isArray(value);
const isText = (value: unknown) => typeof value === "string" && !!value;

/** What a tool answered, as the text an agent reads. Pictures in it stay out. */
function answerOf(output: unknown): string | undefined {
  if (output === undefined || output === null) return;
  if (typeof output === "string") return output;
  if (Array.isArray(output))
    return output
      .flatMap((block) => (isObject(block) && isText(block.text) ? [block.text] : []))
      .join("\n");
  if (!isObject(output)) return String(output);
  const { content, stdout, stderr, file } = output;
  if (content !== undefined) return answerOf(content);
  if (stdout !== undefined || stderr !== undefined) return [stdout, stderr].filter(isText).join("\n");
  if (isObject(file)) return isText(file.content) ? String(file.content) : JSON.stringify(file);
  return JSON.stringify(output);
}
const said = [
  ...["file_path", "notebook_path", "command", "pattern", "path", "url", "query", "skill"],
  ...["description", "title", "label", "message", "locator"],
];

const kinds: Record<string, string> = { create: "add", write: "add", edit: "update" };
const cut = "… output truncated for transport";

/** The files of an edit with their patches, where T3 Code kept them. */
function editsOf({ fileName = "", diffStr = "", changes, operation = "" }: Item) {
  const listed = changes ?? [{ path: fileName, operation: kinds[operation] ?? "update" }];
  const letter = (kind: string) => (kind === "add" ? "A" : kind === "delete" ? "D" : "M");
  const single = listed.length === 1 ? listed[0] : undefined;
  const files: StepFile[] = [];
  if (diffStr.startsWith("diff --git ")) {
    const parts = diffStr.split(/^(?=diff --git )/m);
    // Both name the files in the same order.
    if (parts.length === listed.length)
      for (const [i, { path, operation }] of listed.entries()) {
        const start = parts[i].search(/^@@/m);
        const patch = parts[i].includes(cut) ? null : start < 0 ? "" : parts[i].slice(start);
        if (patch !== "") files.push({ path, status: letter(operation), patch });
      }
  } else if (single && diffStr.includes(cut))
    files.push({ path: single.path, status: letter(single.operation), patch: null });
  else if (single && /^@@/m.test(diffStr))
    files.push({
      path: single.path,
      status: /^@@ -0,0 /m.test(diffStr) ? "A" : letter(single.operation),
      patch: diffStr.slice(diffStr.search(/^@@/m)),
    });
  else if (single && diffStr.startsWith("{")) {
    try {
      files.push(...claudePatches(JSON.parse(diffStr)));
    } catch {
      // T3 Code cut the JSON off.
    }
  } else if (single && changes && diffStr && letter(single.operation) !== "M") {
    const [before, after] = single.operation === "add" ? [null, diffStr] : [diffStr, null];
    const patch = textPatch(single.path, before, after);
    files.push({ path: single.path, status: letter(single.operation), patch });
  }
  const done = listed.map(({ path, operation }): Change => {
    const patch = files.find((file) => file.path === path)?.patch;
    return { path, kind: operation, ...(patch ? codexCounts("update", patch) : {}) };
  });
  return { files, changes: done };
}

function stepOf(item: Item): { step: ToolStep; files?: StepFile[]; html?: string } | undefined {
  const { type, title, input, output, status } = item;
  const base = {
    id: item.nativeItemRef?.nativeId ?? idOf(item.id),
    status:
      status === "completed" || status === "failed"
        ? status
        : ("interrupted" satisfies ToolStep["status"]),
  } as const;
  switch (type) {
    case "command_execution": {
      const { exitCode } = item;
      const failed = !!exitCode && base.status === "completed";
      return {
        step: {
          ...base,
          name: "Command",
          detail: clip(input),
          output: clip(output),
          ...(exitCode !== undefined && { exitCode }),
          ...(failed && { status: "failed" }),
        },
      };
    }
    case "file_change": {
      const { files, changes } = editsOf(item);
      const failed = base.status === "failed";
      return {
        step: {
          ...base,
          name: changes.every(({ kind }) => kind === "add") ? "Write" : "Edit",
          detail: changes.map(({ path }) => path).join(", "),
          ...(failed ? { output: clip(item.diffStr) } : { changes }),
        },
        files: failed ? undefined : files,
      };
    }
    case "dynamic_tool": {
      // The question has a step of its own.
      if (item.toolName === "AskUserQuestion") return;
      const name = item.toolName?.replace(/^t3-code(-direct)?\./, "") ?? "Tool";
      const own = name.split("__").at(-1);
      const args = isObject(input) ? input : {};
      const detail = clip(said.map((key) => args[key]).find(isText) ?? title);
      const step = { ...base, name: name === "view_image" ? "View image" : name, detail };
      if (own === htmlRenderName && typeof args.html === "string" && status === "completed") {
        const { title = "HTML", height = 400 } = args;
        const id = idOf("frame:" + item.id);
        return {
          step: { ...step, output: JSON.stringify({ frame: { id, title, height } }) },
          html: args.html,
        };
      }
      if (own === sendToUserName && status === "completed")
        return {
          step: { ...step, output: JSON.stringify({ sentMessage: plain(String(args.message)) }) },
        };
      return { step: { ...step, output: clip(answerOf(output)) } };
    }
    case "web_search":
      return {
        step: {
          ...base,
          name: "WebSearch",
          detail: clip(item.patterns?.join(", ")),
          output: clip(
            item.results
              ?.map(({ title, url, snippet }) => [title, url, snippet].filter(Boolean).join("\n"))
              .join("\n\n"),
          ),
        },
      };
    case "subagent":
      return {
        step: {
          ...base,
          name: "Agent",
          detail: title ?? undefined,
          subagent: {
            title: title || "Subagent",
            started: time(item.startedAt)!,
            finished: time(item.completedAt) ?? time(item.startedAt),
            steps: [],
            ...(item.result && { result: clip(plain(item.result)) }),
          },
        },
      };
    case "user_input_request": {
      const { questions = [], questionAnswer } = item;
      const asked = questions.map(({ id, question }): Asked => {
        const answer = [questionAnswer?.answers[id] ?? []].flat().join(", ");
        return { question, ...(answer && { answer }) };
      });
      const detail = asked
        .map(({ question, answer }) => `${question} ${answer ?? "Skipped"}`)
        .join("\n");
      return { step: { ...base, id: "question:" + idOf(item.id), name: "Question", detail, asked } };
    }
    case "secret_request":
      return { step: { ...base, name: "request_secret", detail: item.label } };
    case "compaction":
      return { step: { ...base, name: "Compact context" } };
  }
}

const notices: Record<string, string> = {
  background_command: "a background command",
  delegated_task: "a delegated task",
};

/** One run of T3 Code as the messages of a turn. Its items come in the order they happened. */
export function turnOf(run: Run, items: Item[], { titleOf, attach }: Context): Turn | undefined {
  if (!items.length) return;
  const id = idOf(run.id);
  const started = time(run.startedAt ?? run.requestedAt)!;
  const last = items.findLast((item) => item.completedAt ?? item.startedAt)!;
  const finishedAt = time(run.completedAt ?? last.completedAt ?? last.startedAt)!;
  const steps = new Map<string, ToolStep>();
  const patches: StepPatches[] = [];
  const frames: Turn["frames"] = [];
  let user: Message | undefined;
  let reply: ReplyText = {
    text: "",
    answerStepIndex: undefined,
    workMessages: undefined,
    answerWorkIndex: undefined,
  };
  let tasks: Message["tasks"];
  let failure: Item["failure"];
  const say = (value: string, commentary?: true) => {
    if (value.trim())
      reply = appendReplyText(
        reply,
        { type: "text", value, startsMessage: true, commentary },
        steps.size,
      );
  };
  for (const item of items) {
    const { type } = item;
    if (type === "user_message") {
      const resumed = item.messageId?.startsWith("limit-resume:");
      const text = resumed ? CONTINUE_PROMPT : plain(item.text ?? "");
      const files = (item.attachments ?? []).flatMap((file) => attach(file) ?? []);
      const attachments = files.length ? files : undefined;
      if (user) {
        reply = appendSteer(reply, text, steps.size, attachments);
        continue;
      }
      const sender = item.senderThreadId
        ? (titleOf(item.senderThreadId) ?? "another thread")
        : undefined;
      user = {
        role: "user",
        text,
        turnId: id,
        createdAt: time(run.requestedAt),
        ran: ranOn(run.modelSelection),
        ...(attachments && { attachments }),
        ...(sender && { from: sender }),
      };
    } else if (type === "notification" && !user) {
      const from = notices[item.source?.kind ?? ""] ?? "T3 Code";
      const createdAt = time(run.requestedAt);
      user = { role: "user", text: item.summary ?? "", turnId: id, createdAt, from };
    } else if (type === "assistant_message") say(plain(item.text ?? ""));
    else if (type === "system_notice" || type === "notification")
      say(item.message ?? item.summary ?? "", true);
    else if (type === "todo_list") tasks = tasksOf(item.steps ?? []);
    else if (type === "error") failure = item.status === "failed" ? item.failure : undefined;
    else {
      const made = stepOf(item);
      if (!made) continue;
      const { step, files, html } = made;
      steps.set(step.id, step);
      if (files?.length) patches.push({ step: step.id, files });
      if (html) frames.push({ id: idOf("frame:" + item.id), html });
    }
  }
  const status =
    run.status === "completed" ? "completed" : run.status === "failed" ? "failed" : "interrupted";
  const answer: Message = {
    role: "assistant",
    ...reply,
    turnId: id,
    createdAt: started,
    finishedAt,
    ...(steps.size && { steps: [...steps.values()] }),
    ...(tasks?.length && { tasks }),
  };
  if (status === "completed") answer.text = completedText(answer);
  const messages = [...(user ? [user] : []), answer];
  if (status !== "completed") {
    const stoppedByUser = run.status === "interrupted" || run.status === "cancelled";
    const resetsAt = time(failure?.resetAt);
    const text = stoppedByUser
      ? "Stopped"
      : (failure?.message ??
        (run.status === "running"
          ? "This was still running in T3 Code when it was imported."
          : "The turn failed."));
    messages.push({
      role: "error",
      text,
      turnId: id,
      createdAt: finishedAt,
      stoppedByUser,
      ...(failure?.class === "usage_limit" && { limit: { ...(resetsAt && { resetsAt }) } }),
    });
  }
  return { id, messages, started, status, userText: user?.text ?? "", patches, frames };
}

/** The items of an agent that Claude Code or Codex started belong to no run. Each task it got is one. */
export function ownRuns(record: ThreadRecord, items: Item[]): [Run, Item[]][] {
  const tasks: Item[][] = [];
  for (const item of items) {
    if (!tasks.length || item.type === "user_message") tasks.push([]);
    tasks.at(-1)!.push(item);
  }
  return tasks.map((own) => {
    const { id, startedAt } = own[0];
    const { modelSelection } = record;
    return [
      { id: "own:" + id, status: "completed", requestedAt: startedAt, startedAt, modelSelection },
      own,
    ];
  });
}

export function threadOf(
  record: ThreadRecord,
  turns: Turn[],
  home: Pick<Thread, "project" | "worktree">,
  { sessionId, context }: { sessionId?: string; context?: Message["context"] },
): Thread {
  const { modelSelection, lineage, group, issues } = record;
  const messages = turns.flatMap((turn) => turn.messages);
  const answer = messages.findLast(({ role }) => role === "assistant");
  if (answer && context) answer.context = context;
  const createdAt = time(record.createdAt)!;
  const updated = Math.max(createdAt, ...messages.map((m) => m.finishedAt ?? m.createdAt ?? 0));
  const effort = optionOf(modelSelection, "effort", "reasoningEffort");
  const settledAt = time(record.settledAt);
  const settled = record.settledOverride === "settled" || settledAt !== undefined;
  const snoozedUntil = time(record.snoozedUntil);
  const archivedAt = time(record.archivedAt);
  const linked = issues?.flatMap(({ host, scope, key, url, title }) =>
    /^\d+$/.test(key) && host === "github.com"
      ? [{ repository: scope, number: Number(key), title, url }]
      : [],
  );
  return {
    id: idOf(record.id),
    ...home,
    title: record.title,
    ...ranOn(modelSelection),
    ...(typeof effort === "string" && { effort }),
    access: record.runtimeMode === "full-access" ? "full-access" : "approval-required",
    // The session belongs to T3 Code's thread, so the first message copies it.
    ...(sessionId && { sessionId, forkSession: true }),
    ...(lineage.parentThreadId && { parent: idOf(lineage.parentThreadId), agent: "delegate" }),
    ...(group && { group: { id: group.id, name: group.name } }),
    ...(linked?.length && { issues: linked }),
    ...(!home.worktree && record.branch && { branch: record.branch }),
    settled,
    ...(settled && { settledAt: settledAt ?? updated }),
    ...(archivedAt && { archivedAt }),
    ...(snoozedUntil && snoozedUntil > Date.now() && { snoozedUntil }),
    ...(!settled && updated > (time(record.lastVisitedAt) ?? 0) && messages.length && { unread: true }),
    pinned: false,
    createdAt,
    updated,
    messages,
    tabs: [],
    active: "",
    draft: "",
  };
}
