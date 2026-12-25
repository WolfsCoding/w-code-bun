import type { GitEntry, GitScope } from "@w-code/contracts";

// Shared by the preview and host. Keep original line endings and Git's no-newline markers.
export function textHunks(entry: GitEntry, patch: string) {
  if (
    entry.status !== "M" ||
    entry.from ||
    entry.deleted ||
    entry.unavailable ||
    /[\0\uFFFD]|\ndiff /.test(patch) ||
    !patch.endsWith("\n")
  )
    return;
  const [header, ...hunks] = patch.split(/(?<=\n)(?=@@ -\d+(?:,\d+)? \+\d+(?:,\d+)? @@)/);
  // Only accept one normal file, with no rename, type, mode or creation/deletion metadata.
  if (
    !hunks.length ||
    !/^diff --git [^\n]+\nindex [0-9a-f]+\.\.[0-9a-f]+ 100(?:644|755)\n--- [^\n]+\n\+\+\+ [^\n]+\n$/.test(
      header,
    )
  )
    return;
  return { header, hunks };
}

export async function hunkId(scope: GitScope, header: string, hunk: string) {
  const bytes = new TextEncoder().encode(scope + "\0" + header + hunk);
  const hash = new Uint8Array(await crypto.subtle.digest("SHA-256", bytes));
  return Array.from(hash, (byte) => byte.toString(16).padStart(2, "0")).join("");
}

// Earlier hunks are omitted. Align the expected output position with the input so
// Git won't prefer an identical block at the offset introduced by earlier edits.
export function isolatedHunk(hunk: string, reverse: boolean) {
  return hunk.replace(/^@@ -(\d+)(,\d+)? \+(\d+)(,\d+)? @@/, (header, old, before, next, after) => {
    const start = reverse ? next : old;
    if (old === "0" || next === "0") return header;
    return "@@ -" + start + (before ?? "") + " +" + start + (after ?? "") + " @@";
  });
}

// Ordinals count only +/- lines in the verified, unified hunk. The client never
// supplies context or replacement text, even when the preview is side by side.
function selectedHunk(hunk: string, reverse: boolean, lines: number[], offset: number) {
  const invalid = "Select changed lines from the current hunk.";
  if (!Array.isArray(lines) || !lines.length || lines.length > hunk.length) throw Error(invalid);
  const selected = new Set(lines);
  if (selected.size !== lines.length || lines.some((n) => !Number.isSafeInteger(n) || n < 0))
    throw Error(invalid);

  const [header, ...raw] = hunk.slice(0, -1).split("\n");
  const range = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(header);
  if (!range) throw Error(invalid);
  const start = Math.max(1, Number(range[reverse ? 2 : 1]));
  const result: string[] = [];
  let before = 0,
    after = 0,
    ordinal = 0;
  let oldEnd = false,
    newEnd = false;
  function emit(line: string) {
    const old = line[0] !== "+",
      next = line[0] !== "-";
    if ((old && oldEnd) || (next && newEnd))
      throw Error("Select both sides of the last edit to preserve the missing final newline.");
    const ends = line.includes("\n\\ ");
    if (old) {
      before++;
      oldEnd = ends;
    }
    if (next) {
      after++;
      newEnd = ends;
    }
    result.push(line);
  }

  // Keep unselected index lines as context and omit unselected edits from the
  // other side. Pair adjacent replacements so choosing the first of two edits
  // doesn't move its new text below the second, unchanged line.
  const removed: string[] = [],
    added: string[] = [];
  function flush() {
    for (let i = 0; i < Math.max(removed.length, added.length); i++) {
      if (removed[i]) emit(removed[i]);
      if (added[i]) emit(added[i]);
    }
    removed.length = added.length = 0;
  }
  for (let i = 0; i < raw.length; i++) {
    let line = raw[i];
    if (raw[i + 1]?.startsWith("\\ ")) line += "\n" + raw[++i];
    const sign = line[0];
    if (sign === " ") {
      flush();
      emit(line);
      continue;
    }
    if (sign !== "-" && sign !== "+") throw Error(invalid);
    const fromIndex = sign === (reverse ? "+" : "-");
    const keep = selected.delete(ordinal++);
    (sign === "-" ? removed : added).push(keep ? line : fromIndex ? " " + line.slice(1) : "");
  }
  flush();
  if (selected.size) throw Error(invalid);
  // The input is always the index. Only the output position includes the
  // accumulated length changes of earlier *selected* lines, including in reverse.
  const left = before ? start + (reverse ? offset : 0) : 0;
  const right = after ? start + (reverse ? 0 : offset) : 0;
  return {
    body: `@@ -${left},${before} +${right},${after} @@\n${result.join("\n")}\n`,
    delta: reverse ? before - after : after - before,
  };
}

export async function selectedPatch(
  patch: { header: string; hunks: string[] },
  scope: GitScope,
  selections: { hunk: number; hunkId: string; lines: number[] }[],
) {
  const invalid = "Select each changed hunk once, in file order.";
  if (!Array.isArray(selections) || !selections.length || selections.length > patch.hunks.length)
    throw Error(invalid);
  const result = [patch.header];
  let previous = -1,
    offset = 0;
  for (const selection of selections) {
    if (!selection || Object.keys(selection).some((key) => !["hunk", "hunkId", "lines"].includes(key)))
      throw Error(invalid);
    const { hunk, hunkId: expected, lines } = selection;
    if (!Number.isSafeInteger(hunk) || hunk <= previous || hunk >= patch.hunks.length)
      throw Error(invalid);
    const original = patch.hunks[hunk];
    if ((await hunkId(scope, patch.header, original)) !== expected)
      throw Error("Hunk changed or unavailable. Review the file and try again.");
    const { body, delta } = selectedHunk(original, scope === "staged", lines, offset);
    result.push(body);
    previous = hunk;
    offset += delta;
  }
  return result.join("");
}
