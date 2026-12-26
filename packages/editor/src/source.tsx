import { memo, useEffect, useLayoutEffect, useMemo, useRef, useState, type CSSProperties } from "react";
import { head, lineAt, type Selection } from "./model";
import { openingSyntax, syntax, type Token } from "./syntax";
import type { Mark } from "./occurrences";

// Let the browser wrap plain text in small blocks. Only blocks intersecting the
// viewport need React elements for individual tokens, selections and gutters.
const blockSize = 16;
function useWrappedBlocks(
  text: string,
  starts: number[],
  width: number | undefined,
  lineHeight: number,
  tabSize: number,
) {
  const ref = useRef<HTMLDivElement>(null);
  const enabled = width !== undefined && starts.length > 128;
  const blocks = useMemo(() => {
    if (!enabled) return;
    const nodes = [];
    for (let i = 0; i < starts.length; i += blockSize) {
      const end = (starts[i + blockSize] ?? text.length + 1) - 1;
      // pre-wrap drops the trailing empty line without a character on it.
      const blank = end === starts[Math.min(i + blockSize, starts.length) - 1];
      nodes.push(<div key={i}>{text.slice(starts[i], end) + (blank ? "\u200b" : "")}</div>);
    }
    return nodes;
  }, [enabled, starts, text]);
  const [offsets, setOffsets] = useState<number[]>([]);
  useLayoutEffect(() => {
    const node = ref.current;
    if (!node) return;
    const next = Array.from(node.children, (block) => (block as HTMLElement).offsetTop);
    setOffsets((prev) =>
      prev.length === next.length && next.every((y, i) => y === prev[i]) ? prev : next,
    );
  }, [blocks, width, lineHeight, tabSize]);
  return {
    offsets: blocks && offsets.length === blocks.length ? offsets : undefined,
    // Mount alongside the textarea. Inserting a sibling later can restyle
    // every line break in a large, focused native input.
    measure: blocks && (
      <div ref={ref} aria-hidden="true" className="we-blocks" style={{ width: width || undefined }}>
        {blocks}
      </div>
    ),
  };
}

export function wrappedBlockTop(node: HTMLTextAreaElement, row: number) {
  const blocks = node.parentElement!.querySelector(".we-blocks");
  return (blocks?.children[Math.floor(row / blockSize)] as HTMLElement | undefined)?.offsetTop;
}

// Measure a caret against the painted tokens, including wrapped segments.
// A virtualized row may need to be scrolled into the rendered range first.
export function positionBounds(node: HTMLTextAreaElement, starts: number[], pos: number) {
  const row = lineAt(starts, pos);
  const code = node.parentElement!.querySelector<HTMLElement>('[data-row="' + row + '"] .we-code');
  if (!code) return null;
  const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
  let offset = pos - starts[row];
  for (let child = walker.nextNode(); child; child = walker.nextNode()) {
    if (offset <= child.textContent!.length) {
      const range = document.createRange();
      range.setStart(child, offset);
      range.collapse(true);
      return range.getBoundingClientRect();
    }
    offset -= child.textContent!.length;
  }
  return code.getBoundingClientRect();
}

// The textarea owns hit testing. Read the painted text under a point instead, so wrapped
// lines, horizontal scroll and wide characters follow the browser's layout.
export function offsetAt(node: HTMLTextAreaElement, starts: number[], x: number, y: number) {
  const inside = (rects: DOMRectList) =>
    Array.from(rects).some((r) => x >= r.left && x < r.right && y >= r.top - 2 && y <= r.bottom + 2);
  for (const row of node.parentElement!.querySelectorAll<HTMLElement>(".we-row")) {
    const box = row.getBoundingClientRect();
    if (y < box.top || y >= box.bottom) continue;
    const code = row.querySelector(".we-code");
    if (!code) return;
    const walker = document.createTreeWalker(code, NodeFilter.SHOW_TEXT);
    const range = document.createRange();
    let offset = starts[Number(row.dataset.row)];
    for (let child = walker.nextNode(); child; child = walker.nextNode()) {
      const length = child.textContent!.length;
      range.selectNodeContents(child);
      if (inside(range.getClientRects()))
        for (let i = 0; i < length; i++) {
          range.setStart(child, i);
          range.setEnd(child, i + 1);
          if (inside(range.getClientRects())) return offset + i;
        }
      offset += length;
    }
    return;
  }
}

const none = { start: -1, end: -1 };
// One logical line's piece of the selection: corner radius and concave notch classes.
// `to` is -1 when the piece continues into the end-of-line cell.
type Edge = {
  from: number;
  to: number;
  start: string;
  end: string;
  startNotch: string;
  endNotch: string;
};
// The columns a selection covers on one logical line, counting the end-of-line cell.
function piece(text: string, starts: number[], s: Selection, i: number, tabSize: number) {
  if (i < 0 || i >= starts.length) return;
  const start = starts[i],
    end = (starts[i + 1] ?? text.length + 1) - 1;
  if (s.start > end || s.end <= start) return;
  const width = (p: number) => text.slice(start, p).replaceAll("\t", " ".repeat(tabSize)).length;
  const from = Math.max(s.start, start);
  const eol = s.end > end;
  return { from, to: eol ? -1 : s.end, left: width(from), right: eol ? width(end) + 1 : width(s.end) };
}
// Like W Code: a corner is round where a piece sticks out past its neighbour line, flat where
// they line up, and notched where the neighbour sticks out.
function edge(
  text: string,
  starts: number[],
  s: Selection,
  i: number,
  tabSize: number,
): Edge | undefined {
  const c = piece(text, starts, s, i, tabSize);
  if (!c) return;
  const p = piece(text, starts, s, i - 1, tabSize),
    n = piece(text, starts, s, i + 1, tabSize);
  const corner = (mine: number, other: number | undefined, out: number) =>
    other === undefined || (mine - other) * out > 0 ? "round" : mine === other ? "" : "notch";
  const top = [corner(c.left, p?.left, -1), corner(c.right, p?.right, 1)];
  const bottom = [corner(c.left, n?.left, -1), corner(c.right, n?.right, 1)];
  const classes = (side: number, kind: string, a: string, b: string) =>
    (top[side] === kind ? a : "") + (bottom[side] === kind ? b : "");
  const notch = (side: number, name: string) =>
    classes(side, "notch", " we-nt", " we-nb") && name + classes(side, "notch", " we-nt", " we-nb");
  return {
    from: c.from,
    to: c.to,
    start: classes(0, "round", " we-tl", " we-bl"),
    end: classes(1, "round", " we-tr", " we-br"),
    startNotch: notch(0, " we-notch-start"),
    endNotch: notch(1, " we-notch-end"),
  };
}
// Merge syntax runs, search ranges and the painted selection without touching the text input.
function runs(
  text: string,
  start: number,
  end: number,
  tokens: Token[],
  matches: Selection[],
  current: number,
  pair: number[],
  selection: Selection,
  marks: Mark[],
  edge?: Edge,
) {
  const nodes = [];
  let ti = 0,
    mi = 0,
    high = matches.length;
  while (mi < high) {
    const mid = (mi + high) >>> 1;
    const m = matches[mid];
    if (m.end < start || (m.end === start && m.start < start)) mi = mid + 1;
    else high = mid;
  }
  for (let at = start; at <= end;) {
    const match = matches[mi];
    if (match?.start === at && match.end === at) {
      nodes.push(
        <span key={"empty-" + at} className={mi === current ? "we-zero we-current" : "we-zero"} />,
      );
      mi++;
      continue;
    }
    if (at === end) break;
    const token = tokens[ti];
    let stop = Math.min(
      end,
      token ? (token.start > at ? token.start : token.end) : end,
      match ? (match.start > at ? match.start : match.end) : end,
      selection.start > at ? selection.start : selection.end > at ? selection.end : end,
    );
    let kind = token && token.start <= at ? "we-" + token.kind : "";
    if (selection.start <= at && at < selection.end) kind += " we-sel";
    if (match && match.start <= at) kind += mi === current ? " we-hit we-current" : " we-hit";
    for (const mark of marks) {
      if (mark.start > at) stop = Math.min(stop, mark.start);
      else if (mark.end > at) {
        stop = Math.min(stop, mark.end);
        kind += " " + mark.kind;
      }
    }
    if (pair.includes(at)) kind += " we-pair";
    const content = text.slice(at, stop);
    const selected = kind.includes(" we-sel");
    if (edge?.startNotch && at === edge.from)
      nodes.push(<span key={"notch-" + at} className={"we-notch" + edge.startNotch} />);
    // Spaces inside a selection show dots like W Code. The text stays spaces, or wrapping changes.
    const parts = selected ? content.match(/ +|[^ ]+/g)! : [content];
    let offset = at;
    for (const [i, part] of parts.entries()) {
      const className =
        kind +
        (selected && part[0] === " " ? " we-ws" : "") +
        (edge && i === 0 && at === edge.from ? edge.start : "") +
        (edge && i === parts.length - 1 && stop === edge.to ? edge.end : "");
      nodes.push(
        className ? (
          <span key={offset} className={className} data-we-at={offset}>
            {part}
          </span>
        ) : (
          part
        ),
      );
      offset += part.length;
    }
    if (edge?.endNotch && stop === edge.to)
      nodes.push(<span key={"notch-" + stop} className={"we-notch" + edge.endNotch} />);
    if (stop === token?.end) ti++;
    if (stop === match?.end && match.start !== match.end) mi++;
    at = stop;
  }
  return nodes;
}

export const Source = memo(function Source({
  text,
  path,
  starts,
  selection,
  previewLine,
  scope,
  top,
  left,
  height,
  width,
  scrollbar,
  wrap,
  lineHeight,
  tabSize,
  matches,
  index,
  marks,
  selectLine,
}: {
  text: string;
  path: string;
  starts: number[];
  selection: Selection;
  previewLine?: number;
  scope?: Selection;
  top: number;
  left: number;
  height: number;
  width: number;
  scrollbar: number;
  wrap: boolean;
  lineHeight: number;
  tabSize: number;
  matches: Selection[];
  index: number;
  marks: Mark[];
  selectLine: (line: number, extend: boolean) => void;
}) {
  const [opening, finish] = useState(() => {
    if (top) return;
    const colors = openingSyntax(text, path, starts);
    if (colors) return { text, colors };
  });
  useEffect(() => {
    if (!opening) return;
    // Let the browser paint once. A quick switch away cancels the full parse.
    let timer: ReturnType<typeof setTimeout> | undefined;
    const frame = requestAnimationFrame(() => {
      timer = setTimeout(() => finish(undefined), 0);
    });
    return () => {
      cancelAnimationFrame(frame);
      clearTimeout(timer);
    };
  }, [opening]);
  const preview = opening?.text === text && !top ? opening.colors : undefined;
  const { rows, pairs } = useMemo(
    () => preview ?? syntax(text, path, starts),
    [preview, text, path, starts],
  );
  const pos = head(selection);
  const active = lineAt(starts, pos);
  const empty = selection.start === selection.end;
  const bracket = pairs.has(pos) ? pos : pos - 1;
  const pair = empty && pairs.has(bracket) ? [bracket, pairs.get(bracket)!] : [];
  const { offsets, measure } = useWrappedBlocks(
    text,
    starts,
    wrap ? width : undefined,
    lineHeight,
    tabSize,
  );
  const first = top - 4 * lineHeight;
  const last = top + height + 4 * lineHeight;
  const block = offsets ? lineAt(offsets, first) : 0;
  const from = wrap ? block * blockSize : Math.max(0, Math.floor(first / lineHeight));
  const limit = offsets ? (lineAt(offsets, last) + 1) * blockSize : blockSize;
  const to = wrap
    ? measure
      ? Math.min(starts.length, limit)
      : starts.length
    : Math.min(starts.length, Math.ceil(last / lineHeight));
  const origin = offsets?.[block] ?? from * lineHeight;
  const shown = marks.filter((m) => m.end > starts[from] && m.start < (starts[to] ?? text.length));
  const lines = [];
  for (let i = from; i < to; i++) {
    const start = starts[i],
      end = (starts[i + 1] ?? text.length + 1) - 1;
    // The search bounds remain column-exact. Paint the entire logical row,
    // including empty rows and all of a wrapped line, independently of runs.
    const scoped = scope && start <= scope.end && end >= scope.start;
    const piece = empty ? undefined : edge(text, starts, selection, i, tabSize);
    const indent =
      text
        .slice(start, end)
        .match(/^[\t ]+/)?.[0]
        .replaceAll("\t", " ".repeat(tabSize)).length ?? 0;
    lines.push(
      <div
        key={i}
        data-row={i}
        data-preview-line={i === previewLine || undefined}
        className={
          "we-row" +
          (i === active ? (empty ? " we-active" : " we-head") : "") +
          (scoped ? " we-scope" : "")
        }
      >
        <div
          className="we-number"
          onMouseDown={(e) => {
            e.preventDefault();
            selectLine(i, e.shiftKey);
          }}
        >
          {i + 1}
        </div>
        <div className="we-code" style={{ left: -left }}>
          {indent >= tabSize && (
            <div
              className="we-guides"
              style={{ width: "calc(" + Math.floor(indent / tabSize) * tabSize + "ch - 1px)" }}
            />
          )}
          {runs(
            text,
            start,
            end,
            rows[i] ?? [],
            matches,
            index,
            pair,
            empty ? none : selection,
            shown.filter((m) => m.end > start && m.start < end),
            piece,
          )}
          {piece?.to === -1 && (
            <>
              {piece.from === end && piece.startNotch && (
                <span className={"we-notch" + piece.startNotch} />
              )}
              <span className={"we-eol" + (piece.from === end ? piece.start : "") + piece.end} />
              {piece.endNotch && <span className={"we-notch we-notch-eol" + piece.endNotch} />}
            </>
          )}
        </div>
      </div>,
    );
  }
  return (
    <>
      {measure}
      <div
        aria-hidden="true"
        className="we-source"
        style={
          {
            width: width + scrollbar,
            "--we-scrollbar": scrollbar + "px",
            transform: "translateY(" + (origin - top) + "px)",
          } as CSSProperties
        }
      >
        {lines}
      </div>
    </>
  );
});
