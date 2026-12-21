import type { GitEntry, GitScope } from "../protocol";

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
