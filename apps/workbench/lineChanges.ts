// Myers shortest edit path on lines. Stop before a large rewrite can block the UI.
// Keep all original text visible when there's no affordable alignment.
export type Span = { text: string; changed: boolean };
export function lineChanges(left: string | null, right: string | null): [Span[], Span[]] | null {
  const split = (s: string | null) => s?.match(/[^\n]*\n|[^\n]+$/g) ?? [];
  const a = split(left),
    b = split(right);
  if (a.length + b.length > 100_000) return null;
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
