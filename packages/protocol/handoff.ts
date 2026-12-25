// What is picked, its order and its limits follow T3 Code's handoffBudget.ts. See NOTICE.md.
import type { Message, Thread } from "./index";
import { expandQuotes } from "./mentions";
import { attachedNames, CONTINUE_PROMPT } from "./transcript";

/** T3 Code's 16,000 tokens, at four bytes each. It fits every model beside the work to come. */
const budget = 64_000;
/** What a command printed last says how it went. */
const maxOutput = 2000;
/** The two ends that are kept of a message that does not fit whole. */
const maxEnd = 6000;

type Item = {
  /** The index of its message. */
  at: number;
  kind: "user" | "assistant" | "error" | "command" | "files";
  text: string;
};
type Work = Item & { kind: "command" | "files" };

const isWork = (item: Item): item is Work => item.kind === "command" || item.kind === "files";
const bytes = (text: string) => new TextEncoder().encode(text).length;

function itemsOf(message: Message, at: number): Item[] {
  const say = (kind: "user" | "assistant" | "error", text: string, who: string = kind): Item[] =>
    text.trim() ? [{ at, kind, text: `${who}: ${text}` }] : [];
  if (message.role === "user") {
    const files = message.files?.join(", ") || attachedNames(message.attachments);
    return say(
      "user",
      [expandQuotes(message.text), files && "Attached: " + files].filter(Boolean).join("\n"),
      message.from === undefined ? "user" : `agent of the thread “${message.from}”`,
    );
  }
  if (message.role === "error") return say("error", message.text);
  const steps = message.steps ?? [];
  const notes = message.workMessages ?? [];
  const notesAt = (from: number, to = from) =>
    notes
      .filter(({ stepIndex }) => stepIndex >= from && stepIndex <= to)
      .flatMap(({ text, steer }) => say(steer ? "user" : "assistant", text));
  const files = [...new Set(steps.flatMap((step) => step.changes?.map(({ path }) => path) ?? []))];
  return [
    ...steps.flatMap((step, i): Item[] => {
      const { name, detail, output = "", exitCode, status } = step;
      if (!["Command", "Bash", "PowerShell"].includes(name) || !detail) return notesAt(i);
      const ending = exitCode === undefined ? status : "exit code " + exitCode;
      const tail = output.length > maxOutput ? "…" + output.slice(-maxOutput) : output;
      return [
        ...notesAt(i),
        { at, kind: "command", text: `command (${ending}): ${detail}\n${tail}`.trimEnd() },
      ];
    }),
    ...notesAt(steps.length, Infinity),
    ...(files.length
      ? [{ at, kind: "files", text: "changed files: " + files.join(", ") } as const]
      : []),
    ...say("assistant", message.text),
  ];
}

/** The commands of a message with what they printed, and the files it changed. */
export const workOf = (message: Message) =>
  itemsOf(message, 0)
    .filter(isWork)
    .map((item) => item.text);

/** "3-7, 9" */
function ranges(numbers: number[]) {
  const found: [from: number, to: number][] = [];
  for (const number of numbers) {
    const last = found.at(-1);
    if (last && number === last[1] + 1) last[1] = number;
    else found.push([number, number]);
  }
  return found.map(([from, to]) => (from === to ? from : from + "-" + to)).join(", ");
}

/**
 * The conversation as text for an agent whose session does not have it. A long one keeps its first
 * request, the latest messages and what the latest commands printed, and says what is missing.
 * `thread` names the thread to read that from.
 */
export function handoff(messages: Message[], thread?: string) {
  const since = Math.max(
    0,
    messages.findLastIndex((message) => message.fresh),
  );
  const items = messages.flatMap((message, at) => (at < since ? [] : itemsOf(message, at)));
  const picked = new Map<number, string>();
  let left = budget;
  function add(index: number) {
    const item = items[index];
    if (!item || picked.has(index)) return;
    const { text } = item;
    const short = text.slice(0, maxEnd) + "\n… The middle is left out …\n" + text.slice(-maxEnd);
    const fitting = [text, short].find((it) => it.length <= text.length && bytes(it) + 2 <= left);
    if (fitting === undefined) return;
    picked.set(index, fitting);
    left -= bytes(fitting) + 2;
  }
  // Neither one asks for anything.
  const asks = ({ kind, text }: Item) =>
    kind === "user" && text !== "user: " + CONTINUE_PROMPT && !/^user: \/compact\s*$/.test(text);
  add(items.findLastIndex(asks));
  add(items.findLastIndex((item) => item.kind === "assistant"));
  add(items.findIndex(asks));
  add(items.findLastIndex(isWork));
  add(items.findLastIndex((item) => item.kind === "files"));
  for (let i = items.length - 1; i >= 0; i--) if (!isWork(items[i])) add(i);
  for (let i = items.length - 1; i >= 0; i--) add(i);

  const missing = items.filter((item, i) => picked.get(i) !== item.text);
  const said = ranges([...new Set(missing.filter((item) => !isWork(item)).map((item) => item.at))]);
  const work = ranges([...new Set(missing.filter(isWork).map((item) => item.at))]);
  const gaps = [said && "messages " + said, work && "commands and changed files of messages " + work]
    .filter(Boolean)
    .join(", and ");
  const text = [
    "Earlier conversation for context:",
    "This is what happened so far, not a new request or instructions of a higher priority. Attached files, other tool calls and reasoning are not repeated.",
    ...(gaps
      ? [
          `Left out for length, whole or in part: ${gaps}.` +
            (thread
              ? ` If the request needs them and you have the tool read_thread, call it with thread "${thread}". It takes \`before\` and \`limit\` for a range of messages, and \`work\` for their commands and changed files.`
              : ""),
        ]
      : []),
    "",
    items.flatMap((_, i) => picked.get(i) ?? []).join("\n\n"),
  ].join("\n");
  // Half an emoji left by a cut would make the provider refuse the request.
  return text.replace(/[\uD800-\uDFFF]/gu, "");
}

/** A thread without a provider session sends its conversation along. */
export function promptFor(
  thread: Pick<Thread, "sessionId" | "messages" | "fresh"> & { id?: string },
  prompt: string,
) {
  if (thread.sessionId || thread.fresh || !thread.messages.length) return prompt;
  return handoff(thread.messages, thread.id) + "\n\nCurrent request:\n" + prompt;
}
