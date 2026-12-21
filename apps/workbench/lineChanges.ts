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
  const limit = 512,
    offset = limit + 1;
  const reach = new Int32Array(2 * limit + 3);
  const trace: Int32Array[] = [];
  let budget = 2_000_000;
  function previous(row: Int32Array, d: number, k: number) {
    return k === -d || (k !== d && row[offset + k - 1] < row[offset + k + 1]) ? k + 1 : k - 1;
  }
  for (let d = 0; d <= limit; d++) {
    trace.push(reach.slice());
    for (let k = -d; k <= d; k += 2) {
      const prev = previous(reach, d, k);
      let x = reach[offset + prev] + Number(prev < k),
        y = x - k;
      while (x < a.length && y < b.length && a[x] === b[y]) {
        if (--budget < 0) return null;
        x++;
        y++;
      }
      reach[offset + k] = x;
      if (x !== a.length || y !== b.length) continue;
      const removed = new Set<number>(),
        added = new Set<number>();
      for (let step = d; step > 0; step--) {
        const row = trace[step],
          diagonal = x - y;
        const prior = previous(row, step, diagonal);
        x = row[offset + prior];
        y = x - prior;
        if (prior < diagonal) removed.add(x);
        else added.add(y);
      }
      return [spans(a, removed), spans(b, added)];
    }
  }
  return null;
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
export function alignChanges(changes: [Span[], Span[]], expanded = false) {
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
    if (!changed && !expanded && length > 8) {
      take(3);
      take(length - 6, true);
      take(3);
    } else take(length);
  }
  return blocks;
}
