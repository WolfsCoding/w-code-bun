import type { SearchGroup } from "../../../packages/protocol/search";
import type { BufferEdit } from "../../../packages/editor/bufferEdits";
import type { SearchBuffers } from "../../../packages/workspace/searchText";
import type { Workspace } from "../app/workspace";

export type ApplySearchEdits = (edits: BufferEdit[]) => void;
export type SearchTarget = SearchGroup & { before?: string };

export class DirtyFileError extends Error {
  constructor(readonly path: string) {
    super("Unsaved content changed in " + path + ". Review the matches and try again.");
  }
}

export function occurrenceCount(groups: SearchGroup[]) {
  return groups.reduce(
    (sum, group) => sum + group.lines.reduce((n, line) => n + line.occurrences.length, 0),
    0,
  );
}

// Capture only the affected buffers, at preview time (before opening confirmation).
export function previewMatches(groups: SearchGroup[], buffers: SearchBuffers): SearchTarget[] {
  return groups.map((group) =>
    group.version === null ? { ...group, before: buffers[group.path]?.text } : group,
  );
}

function replaceText({ path, lines }: SearchGroup, before: string) {
  let cursor = 0;
  const parts = [];
  for (const { occurrences } of lines) {
    for (const { start, end, replacement } of occurrences) {
      if (replacement === undefined || start < cursor || end < start || end > before.length)
        throw Error("Invalid replacement preview.");
      parts.push(before.slice(cursor, start), replacement);
      cursor = end;
    }
  }
  parts.push(before.slice(cursor));
  const after = parts.join("");
  if (after === before) return;
  const bytes = new TextEncoder().encode(after).length;
  if (bytes > 1024 * 1024 || after.includes("\0"))
    throw Error("Invalid or oversized replacement in " + path);
  return { edit: { path, before, after }, bytes };
}

export async function replaceMatches(
  targets: SearchTarget[],
  request: Workspace["call"],
  editor: { buffers: () => SearchBuffers; apply: ApplySearchEdits },
) {
  function checkBuffers() {
    const buffers = editor.buffers();
    for (const { path, version, before } of targets) {
      const current = buffers[path];
      const dirty = current && current.text !== current.saved;
      if (version === null ? !dirty || current.text !== before : dirty) throw new DirtyFileError(path);
    }
  }

  // Check all disk versions and raw buffer snapshots before publishing any change.
  checkBuffers();
  const local: BufferEdit[] = [];
  const disk: (BufferEdit & { version: string })[] = [];
  let total = 0;
  for (const target of targets) {
    const { path, version } = target;
    let before = target.before;
    if (version !== null) {
      const file = await request("read", path);
      if (file.version !== version)
        throw Error(path + " changed on disk. Refresh the search and review the matches.");
      before = file.text;
    }
    if (before === undefined) throw new DirtyFileError(path);
    const change = replaceText(target, before);
    if (!change) continue;
    total += change.bytes;
    if (total > 32 * 1024 * 1024) throw Error("Too many files to replace at once. Narrow the search.");
    if (version === null) local.push(change.edit);
    else disk.push({ ...change.edit, version });
  }

  // Keep the undoable batch last. If a mixed operation races, restore only disk
  // writes whose exact published version is still present and whose tab is clean.
  const saved: (BufferEdit & { version: string })[] = [];
  try {
    for (const edit of disk) {
      checkBuffers();
      const { version } = await request("save", edit.path, edit.after, edit.version);
      saved.push({ ...edit, version });
    }
    if (local.length) {
      checkBuffers();
      editor.apply(local);
    }
  } catch (error) {
    const failure = error instanceof Error ? error : Error(String(error));
    let remaining = saved.length;
    if (local.length) {
      for (const { path, before, version } of saved.reverse()) {
        const current = editor.buffers()[path];
        if (current && current.text !== current.saved) continue;
        try {
          await request("save", path, before, version);
          remaining--;
        } catch {
          // A concurrent edit takes precedence over rollback.
        }
      }
    }
    if (remaining)
      failure.message = "Updated " + remaining + " file(s) before stopping. " + failure.message;
    throw failure;
  }
  return saved.length + local.length;
}
