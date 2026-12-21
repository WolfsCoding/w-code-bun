// Myers shortest edit path on lines. Stop before a large rewrite can block the UI.
// Keep all original text visible when there's no affordable alignment.
export type Span = { text: string; changed: boolean };
const split = (s: string | null): string[] => s?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
export function lineChanges(left: string | null, right: string | null): [Span[], Span[]] | null {
  const a = split(left),
    b = split(right);
  if (a.length + b.length > 100_000) return null;
  if (!left || !right) {
    const whole = (text: string | null) => (text ? [{ text, changed: true }] : []);
    return [whole(left), whole(right)];
  }
  // Distance d reaches only d + 1 diagonals (-d, -d+2, ..., d). Packing
  // those entries doubles the edit limit within the same ~2 MiB trace budget.
  const limit = 1024;
  const trace: Int32Array[] = [];
  let budget = 2_000_000;
  function removal(row: Int32Array, index: number) {
    return index > 0 && (index === row.length || row[index - 1] >= row[index]);
  }
  for (let d = 0; d <= limit; d++) {
    const previous = trace[d - 1];
    const reach = new Int32Array(d + 1);
    trace.push(reach);
    for (let i = 0; i <= d; i++) {
      const diagonal = 2 * i - d;
      let x = !previous ? 0 : removal(previous, i) ? previous[i - 1] + 1 : previous[i];
      let y = x - diagonal;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        if (--budget < 0) return null;
        x++;
        y++;
      }
      reach[i] = x;
      if (x !== a.length || y !== b.length) continue;
      const removed = new Set<number>(),
        added = new Set<number>();
      for (let step = d; step > 0; step--) {
        const row = trace[step - 1];
        const index = (x - y + step) / 2;
        const remove = removal(row, index);
        const prior = remove ? index - 1 : index;
        x = row[prior];
        y = x - (2 * prior - (step - 1));
        if (remove) removed.add(x);
        else added.add(y);
      }
      return [spans(a, removed), spans(b, added)];
    }
  }
  // A contiguous rewrite can exceed the edit budget even for a small file.
  // Trim the common edges before considering the cost of the rewrite.
  let start = 0,
    end = 0;
  const overlap = Math.min(a.length, b.length);
  while (start < overlap && a[start] === b[start]) start++;
  while (start + end < overlap && a[a.length - 1 - end] === b[b.length - 1 - end]) end++;
  const old = new Set(a.slice(start, a.length - end));
  for (let i = start; i < b.length - end; i++) if (old.has(b[i])) return alignRewrite(a, b, start, end);
  function rewrite(lines: string[]) {
    return [
      { text: lines.slice(0, start).join(""), changed: false },
      { text: lines.slice(start, lines.length - end).join(""), changed: true },
      { text: lines.slice(lines.length - end).join(""), changed: false },
    ].filter((span) => span.text.length);
  }
  return [rewrite(a), rewrite(b)];
}

// For dense edits Myers needs a long trace. A bounded longest common subsequence
// table keeps repeated braces and empty lines aligned within a small rewrite.
function alignRewrite(a: string[], b: string[], start: number, end: number): [Span[], Span[]] | null {
  const rows = a.length - end - start + 1;
  const cols = b.length - end - start + 1;
  if (rows * cols > 1_000_000) {
    // Scattered substitutions can exceed both the trace and table budgets.
    // If the unmatched sets are disjoint, the aligned rows already match
    // every line as often as it occurs on the less frequent side.
    if (rows !== cols) return null;
    const edits = new Set<number>();
    const removed = new Set<string>();
    for (let i = start; i < a.length - end; i++) {
      if (a[i] === b[i]) continue;
      edits.add(i);
      if (edits.size > 2_000) return null;
      removed.add(a[i]);
    }
    for (const i of edits) if (removed.has(b[i])) return null;
    return [spans(a, edits), spans(b, edits)];
  }
  const lengths = new Uint16Array(rows * cols);
  for (let i = 1; i < rows; i++) {
    for (let j = 1; j < cols; j++) {
      const cell = i * cols + j;
      lengths[cell] =
        a[start + i - 1] === b[start + j - 1]
          ? lengths[cell - cols - 1] + 1
          : Math.max(lengths[cell - cols], lengths[cell - 1]);
    }
  }
  const removed = new Set<number>(),
    added = new Set<number>();
  let i = rows - 1,
    j = cols - 1;
  while (i || j) {
    const cell = i * cols + j;
    if (i && lengths[cell] === lengths[cell - cols]) removed.add(start + --i);
    else if (j && lengths[cell] === lengths[cell - 1]) added.add(start + --j);
    else {
      i--;
      j--;
    }
  }
  return [spans(a, removed), spans(b, added)];
}
function spans(lines: string[], edits: Set<number>) {
  const result: Span[] = [];
  let start = 0;
  for (let i = 1; i <= lines.length; i++) {
    if (i === lines.length || edits.has(i) !== edits.has(start)) {
      result.push({ changed: edits.has(start), text: lines.slice(start, i).join("") });
      start = i;
    }
  }
  return result;
}

// One block per run, so a long insertion needs only a single highlight and gutter.
export type ComparisonBlock = {
  sides: { text: string; start: number; count: number }[];
  height: number;
  changed: boolean;
  hidden?: number;
};
export function alignChanges(
  changes: [Span[], Span[]],
  expanded: ReadonlySet<number> | "all" = new Set(),
) {
  const sides = changes.map((spans) =>
    spans.map((span) => ({
      changed: span.changed,
      lines: split(span.text),
      offset: 0,
    })),
  );
  const position = [1, 1];
  const blocks: ComparisonBlock[] = [];
  const next = [0, 0];
  const heads = () => sides.map((side, i) => side[next[i]]);
  while (true) {
    const pair = heads();
    if (!pair[0] && !pair[1]) break;
    // An insertion on one side can split an unchanged run on the other.
    const changed = pair.some((span) => span?.changed);
    const available = pair.map((span) =>
      span?.changed === changed ? span.lines.length - span.offset : 0,
    );
    const length = changed ? Math.max(...available) : Math.min(...available);
    if (!length) throw Error("Inconsistent comparison context");
    function take(size: number, collapse = false) {
      const sides = pair.map((span, i) => {
        const count = Math.min(available[i], size);
        const start = position[i];
        if (!count) return { text: "", start, count };
        const text = collapse ? "" : span.lines.slice(span.offset, span.offset + count).join("");
        position[i] += count;
        span.offset += count;
        if (span.offset === span.lines.length) next[i]++;
        return { text, start, count };
      });
      blocks.push({ sides, changed, height: collapse ? 1 : size, hidden: collapse ? size : undefined });
    }
    if (!changed && length > 8 && expanded !== "all" && !expanded.has(position[0] + 3)) {
      take(3);
      take(length - 6, true);
      take(3);
    } else take(length);
  }
  return blocks;
}
