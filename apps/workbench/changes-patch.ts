export type Line = { old?: number; next?: number; sign: string; text: string };
export type Row = { left?: Line; right?: Line; hunk?: string; hunkIndex?: number };

// Only parse +/- inside a hunk. Headers, pure renames and mode-only changes have no numbered lines.
export function parsePatch(patch: string, split: boolean) {
  const rows: Row[] = [];
  let old = 0,
    next = 0,
    added = 0,
    removed = 0,
    hunkIndex = 0,
    inHunk = false;
  const before: Line[] = [],
    after: Line[] = [],
    metadata: string[] = [];
  function flush() {
    for (let i = 0; i < Math.max(before.length, after.length); i++) {
      rows.push({ left: before[i], right: after[i] });
    }
    before.length = after.length = 0;
  }
  for (const raw of patch.split(/\r?\n/)) {
    const header = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/.exec(raw);
    if (header) {
      flush();
      inHunk = true;
      old = Number(header[1]);
      next = Number(header[2]);
      rows.push({ hunk: raw, hunkIndex: hunkIndex++ });
      continue;
    }
    if (raw.startsWith("diff ")) inHunk = false;
    if (!inHunk) {
      if (
        /^(?:Binary files|rename |copy |old mode|new mode|new file|deleted file|Unmerged path)/.test(raw)
      )
        metadata.push(raw);
      continue;
    }
    const sign = raw[0],
      text = raw.slice(1);
    if (sign === "-" || sign === "+") {
      const line: Line = { sign, text };
      if (sign === "-") {
        line.old = old++;
        removed++;
      } else {
        line.next = next++;
        added++;
      }
      if (split) (sign === "-" ? before : after).push(line);
      else rows.push({ left: line });
    } else if (sign === " ") {
      flush();
      const line = { old: old++, next: next++, sign, text };
      rows.push({ left: line, right: split ? line : undefined });
    } else if (sign === "\\") {
      flush();
      rows.push({ hunk: raw });
    }
  }
  flush();
  return { rows, added, removed, metadata };
}
