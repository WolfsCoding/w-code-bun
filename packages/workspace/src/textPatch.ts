import { diffLines, FILE_HEADERS_ONLY, formatPatch, structuredPatch } from "diff";
import type { TurnChange } from "@w-code/contracts";

/** Stop comparing as soon as the turn qualifies for automatic review. */
export function largeTurnDiff(files: Pick<TurnChange, "before" | "after">[]) {
  if (files.length >= 3) return true;
  let remaining = 50;
  for (const { before, after } of files) {
    const changes = diffLines(before ?? "", after ?? "", { maxEditLength: remaining - 1 });
    if (!changes) return true;
    for (const change of changes) {
      if (change.added || change.removed) remaining -= change.count;
    }
    if (remaining <= 0) return true;
  }
  return false;
}

const linesOf = (text: string) => text.match(/[^\n]*\n|[^\n]+$/g) ?? [];

/** What Git would write for a file whose whole old and new text is known. null is no file. */
export function textPatch(path: string, before: string | null, after: string | null, context = 3) {
  if (before === after) return "";
  const from = before === null ? "/dev/null" : "a/" + path;
  const to = after === null ? "/dev/null" : "b/" + path;
  const [old, next] = [before ?? "", after ?? ""];
  // The limits stop a rewritten file from holding up the view.
  const patch = structuredPatch(from, to, old, next, undefined, undefined, {
    context,
    maxEditLength: 5000,
    timeout: 300,
  }) ?? {
    oldFileName: from,
    newFileName: to,
    oldHeader: undefined,
    newHeader: undefined,
    index: undefined,
    hunks: [replaced(linesOf(old), linesOf(next))],
  };
  const mode =
    before === null ? "new file mode 100644\n" : after === null ? "deleted file mode 100644\n" : "";
  return `diff --git a/${path} b/${path}\n${mode}` + formatPatch(patch, FILE_HEADERS_ONLY);
}

function replaced(old: string[], next: string[]) {
  const side = (sign: string, lines: string[]) =>
    lines.flatMap((line) =>
      line.endsWith("\n") ? [sign + line.slice(0, -1)] : [sign + line, "\\ No newline at end of file"],
    );
  return {
    oldStart: 1,
    oldLines: old.length,
    newStart: 1,
    newLines: next.length,
    lines: [...side("-", old), ...side("+", next)],
  };
}
