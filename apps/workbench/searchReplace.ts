import type { SearchGroup } from "../../packages/protocol/search";
import type { call } from "./api";

export class DirtyFileError extends Error {
  constructor(readonly path: string) {
    super("Unsaved changes in " + path + ". Save or discard them before replacing.");
  }
}

export function occurrenceCount(groups: SearchGroup[]) {
  return groups.reduce(
    (sum, group) => sum + group.lines.reduce((n, line) => n + line.occurrences.length, 0),
    0,
  );
}

// Plan every edit against its previewed version before publishing any file.
// The host repeats the version check in save, covering races after preflight.
export async function replaceMatches(
  groups: SearchGroup[],
  dirty: (path: string) => boolean,
  request: typeof call,
) {
  function check(path: string) {
    if (dirty(path)) throw new DirtyFileError(path);
  }
  const edits = [];
  let total = 0;
  let saved = 0;
  try {
    for (const { path } of groups) check(path);
    for (const { path, version, lines } of groups) {
      // An in-memory preview is never a disk edit, even if saved while confirming.
      if (version === null) throw new DirtyFileError(path);
      const file = await request("read", path);
      if (file.version !== version)
        throw Error(path + " changed on disk. Refresh the search and review the matches.");
      let cursor = 0;
      const parts = [];
      for (const { occurrences } of lines) {
        for (const { start, end, replacement } of occurrences) {
          if (replacement === undefined || start < cursor || end < start || end > file.text.length)
            throw Error("Invalid replacement preview.");
          parts.push(file.text.slice(cursor, start), replacement);
          cursor = end;
        }
      }
      parts.push(file.text.slice(cursor));
      const text = parts.join("");
      if (text === file.text) continue;
      const bytes = new TextEncoder().encode(text).length;
      if (bytes > 1024 * 1024 || text.includes("\0"))
        throw Error("Invalid or oversized replacement in " + path);
      total += bytes;
      if (total > 32 * 1024 * 1024) throw Error("Too many files to replace at once. Narrow the search.");
      edits.push({ path, version, text });
    }
    for (const { path } of edits) check(path);
    for (const { path, version, text } of edits) {
      check(path);
      await request("save", path, text, version);
      saved++;
    }
  } catch (error) {
    const failure = error instanceof Error ? error : Error(String(error));
    if (saved) failure.message = "Updated " + saved + " file(s) before stopping. " + failure.message;
    throw failure;
  }
  return saved;
}
