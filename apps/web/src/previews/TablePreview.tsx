import { useLayoutEffect, useMemo, useRef, useState } from "react";
import { parseTable, separatorOf } from "./csv";

const rowHeight = 26;
const sampled = 200;

type Grid = {
  head: string[];
  rows: string[][];
  columns: number;
  label: string;
  /** Stands below the table in place of its size. */
  summary?: string;
  /** What stands below the table after its size. */
  note?: string;
};

/** A table of any length. Only the rows near the visible ones are in the page. */
export function Grid({ head, rows, columns, label, summary, note }: Grid) {
  const widths = useMemo(() => {
    const longest = Array<number>(columns).fill(4);
    for (const row of [head, ...rows.slice(0, sampled)])
      for (const [i, cell] of row.entries())
        longest[i] = Math.max(longest[i], Math.min(cell.length, 40));
    return longest.map((length) => length * 9 + 20);
  }, [head, rows, columns]);
  const view = useRef<HTMLDivElement>(null);
  const [shown, show] = useState({ first: 0, count: 60 });
  function measure() {
    const { scrollTop, clientHeight } = view.current!;
    // Steps of ten rows, so most scroll events change nothing.
    const first = Math.max(0, Math.floor(scrollTop / rowHeight / 10) * 10 - 10);
    const count = Math.ceil(clientHeight / rowHeight / 10) * 10 + 30;
    show((old) => (old.first === first && old.count === count ? old : { first, count }));
  }
  useLayoutEffect(() => {
    const observer = new ResizeObserver(measure);
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, []);
  const body = rows.slice(shown.first, shown.first + shown.count);
  const total = rows.length;
  const numbers = Math.max(2, String(total).length) * 9 + 22;
  const spacer = (height: number) =>
    height > 0 && (
      <tr aria-hidden style={{ height }}>
        <td colSpan={columns + 1} />
      </tr>
    );
  const cells = (row: string[]) =>
    widths.map((_, i) => (
      <td key={i} data-tip={row[i]?.length > 30 ? row[i].slice(0, 1000) : undefined}>
        {row[i]?.slice(0, 500)}
      </td>
    ));
  return (
    <div className="preview-table">
      <div ref={view} onScroll={measure} tabIndex={0} aria-label={label} role="region">
        <table
          aria-rowcount={total + 1}
          style={{ width: widths.reduce((sum, width) => sum + width, numbers) }}
        >
          <colgroup>
            <col style={{ width: numbers }} />
            {widths.map((width, i) => (
              <col key={i} style={{ width }} />
            ))}
          </colgroup>
          <thead>
            <tr>
              <th />
              {widths.map((_, i) => (
                <th
                  key={i}
                  scope="col"
                  data-tip={head[i]?.length > 30 ? head[i].slice(0, 1000) : undefined}
                >
                  {head[i]?.slice(0, 500)}
                </th>
              ))}
            </tr>
          </thead>
          <tbody>
            {spacer(shown.first * rowHeight)}
            {body.map((row, i) => (
              <tr key={shown.first + i} aria-rowindex={shown.first + i + 2}>
                <th scope="row">{shown.first + i + 1}</th>
                {cells(row)}
              </tr>
            ))}
            {spacer((total - shown.first - body.length) * rowHeight)}
          </tbody>
        </table>
      </div>
      <footer className="row preview-bar">
        {summary ??
          `${total.toLocaleString("en-US")} ${total === 1 ? "row" : "rows"} · ${columns} ${columns === 1 ? "column" : "columns"}`}
        {note && " · " + note}
      </footer>
    </div>
  );
}

export function TablePreview({ text, path, partial }: { text: string; path: string; partial: boolean }) {
  const { head, rows, columns, cut } = useMemo(() => {
    const { rows, ...table } = parseTable(text, separatorOf(text, path));
    return { ...table, head: rows[0], rows: rows.slice(1) };
  }, [text, path]);
  if (!head) return <div className="welcome">This table is empty.</div>;
  return (
    <Grid
      {...{ head, rows, columns }}
      label="Table preview"
      note={cut || partial ? "The file is larger. This is its first part." : undefined}
    />
  );
}
