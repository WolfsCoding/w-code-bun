import { FILE_HEADERS_ONLY, formatPatch, type StructuredPatchHunk } from "diff";
import { textPatch } from "@w-code/workspace/textPatch";
import type { CodexItem } from "./activity";

/** One file of a tool call, as the provider reported the edit. */
export type StepFile = {
  path: string;
  /** Git's letter for an added, modified or deleted file. */
  status: "A" | "M" | "D";
  /** null when it is not kept: the edit is very large, or the file holds credentials. */
  patch: string | null;
};
/** What one tool call changed. Subagents' calls are among them. */
export type StepPatches = { step: string; files: StepFile[] };

/** Codex reports a new or deleted file with its text, and an edit with hunks that have no header. */
export function codexPatches(changes: CodexItem["changes"] = []): StepFile[] {
  return changes.flatMap(({ path, kind, diff }): StepFile[] => {
    if (!diff) return [];
    if (!diff.startsWith("diff --git ")) {
      if (kind.type === "add") return [{ path, status: "A", patch: textPatch(path, null, diff) }];
      if (kind.type === "delete") return [{ path, status: "D", patch: textPatch(path, diff, null) }];
    }
    const status = kind.type === "add" ? "A" : kind.type === "delete" ? "D" : "M";
    return [{ path, status, patch: diff }];
  });
}

type ClaudeResult = {
  type?: string;
  filePath?: string;
  content?: string;
  structuredPatch?: StructuredPatchHunk[];
};
/** Claude Code adds the hunks of an edit, with the file's line numbers, to the tool's result. */
export function claudePatches(result: unknown): StepFile[] {
  if (!result || typeof result !== "object") return [];
  const { type, filePath: path, content, structuredPatch: hunks }: ClaudeResult = result;
  if (typeof path !== "string" || !Array.isArray(hunks)) return [];
  if (type === "create")
    return typeof content === "string"
      ? [{ path, status: "A", patch: textPatch(path, null, content) }]
      : [];
  if (!hunks.length) return [];
  const names = { oldFileName: "a/" + path, newFileName: "b/" + path };
  const patch = { ...names, oldHeader: undefined, newHeader: undefined, index: undefined, hunks };
  return [{ path, status: "M", patch: formatPatch(patch, FILE_HEADERS_ONLY) }];
}

type AcpContent = { type?: string; path?: string; oldText?: string | null; newText?: string };
export function acpPatches(content: AcpContent[] | null | undefined): StepFile[] {
  return (content ?? []).flatMap(({ type, path, oldText, newText }): StepFile[] =>
    type === "diff" && path
      ? [
          {
            path,
            status: oldText == null ? "A" : "M",
            patch: textPatch(path, oldText ?? null, newText ?? ""),
          },
        ]
      : [],
  );
}
