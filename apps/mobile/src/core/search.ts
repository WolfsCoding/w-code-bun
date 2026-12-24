import type { Message, Thread } from "../../../../packages/protocol";
import type { Row } from "./list";

/** `message` is the one that matched, counted from the thread's first, and `text` what is around it. */
export type Hit = { row: Row; message?: number; text?: string };

const lead = 24;
const length = 140;
/** Roughly the text that Markdown shows. */
const plain = (markdown: string) =>
  markdown.replace(/!?\[([^\]\n]*)\]\([^)\n]*\)/g, "$1").replace(/\*\*|~~|`+|^#{1,6} /gm, "");

function excerpt(text: string, word: string) {
  const shown = plain(text).replace(/\s+/g, " ");
  const at = Math.max(0, shown.toLowerCase().indexOf(word) - lead);
  const start = at && shown.indexOf(" ", at) + 1;
  return (start ? "…" : "") + shown.slice(start, start + length);
}
function searchMessages(messages: Message[], words: string[]): Omit<Hit, "row"> | undefined {
  for (let message = messages.length - 1; message >= 0; message--) {
    const { role, text, workMessages = [] } = messages[message];
    if (role === "error") continue;
    for (const written of [text, ...workMessages.map((item) => item.text)]) {
      const folded = written.toLowerCase();
      if (words.every((word) => folded.includes(word)))
        return { message, text: (role === "user" ? "You: " : "") + excerpt(written, words[0]) };
    }
  }
}
// The last search of each conversation. A list draws again whenever a thread changes.
const searched = new WeakMap<Message[], { key: string; hit?: Omit<Hit, "row"> }>();
function found({ messages }: Thread, words: string[]) {
  const key = words.join(" ");
  let last = searched.get(messages);
  if (last?.key !== key) searched.set(messages, (last = { key, hit: searchMessages(messages, words) }));
  return last.hit;
}

/**
 * The threads that hold every word: in the title first, then in what the row names, then in what was
 * written. Within these the latest is first.
 */
export function searchRows(rows: Row[], query: string): Hit[] {
  const words = query.toLowerCase().split(/\s+/).filter(Boolean);
  if (!words.length) return [];
  const ranked: Hit[][] = [[], [], []];
  for (const row of [...rows].sort((a, b) => b.thread.updated - a.thread.updated)) {
    const { thread, project, computer } = row;
    const title = thread.title.toLowerCase();
    const about = [
      title,
      project,
      computer,
      thread.worktree?.split(/[\\/]/).pop() ?? "",
      ...(thread.pullRequests ?? []).map((pull) => `#${pull.number} ${pull.title}`),
      ...(thread.issues ?? []).map((issue) => issue.title),
    ]
      .join("\n")
      .toLowerCase();
    const holds = (text: string) => words.every((word) => text.includes(word));
    if (holds(title)) ranked[0].push({ row });
    else if (holds(about)) ranked[1].push({ row });
    // One letter is in nearly every message.
    else if (words.some((word) => word.length > 1)) {
      const hit = found(thread, words);
      if (hit) ranked[2].push({ row, ...hit });
    }
  }
  return ranked.flat();
}
