import type { Change } from "./activity";

export type LineCounts = Pick<Change, "added" | "removed">;
const linesOf = (text: string) => (text ? text.replace(/\n$/, "").split("\n").length : 0);
const count = (lines: string[]): LineCounts => ({
  added: lines.filter((line) => line.startsWith("+")).length,
  removed: lines.filter((line) => line.startsWith("-")).length,
});

/** Codex sends a patch for an update, and the whole text of a file it adds or deletes. */
export function codexCounts(kind: string, diff?: string): LineCounts {
  if (diff === undefined) return {};
  if (kind === "add") return { added: linesOf(diff), removed: 0 };
  if (kind === "delete") return { added: 0, removed: linesOf(diff) };
  // A file that only moved.
  if (!diff) return {};
  const lines = diff.split("\n");
  // Before the first hunk, + and - name the files.
  const start = lines.findIndex((line) => line.startsWith("@@"));
  return count(lines.slice(Math.max(0, start)));
}

/** What Claude Code says an edit did, in `tool_use_result`. */
export function claudeCounts(result: unknown): LineCounts {
  if (!result || typeof result !== "object") return {};
  const { structuredPatch: hunks, type, content } = result as Record<string, unknown>;
  if (type === "create" && typeof content === "string") return { added: linesOf(content), removed: 0 };
  if (!Array.isArray(hunks)) return {};
  return count(hunks.flatMap((hunk) => (Array.isArray(hunk?.lines) ? hunk.lines.map(String) : [])));
}
