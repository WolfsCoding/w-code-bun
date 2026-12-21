import { memo, useMemo, type CSSProperties } from "react";
import { head, lineAt, type Selection } from "./model";
import type { Problem } from "./language/protocol";
import { syntax, type Token } from "./syntax";
import type { Mark } from "./occurrences";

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

const none = { start: -1, end: -1 };
// Merge syntax runs, search ranges and the painted selection without touching the text input.
function runs(
  text: string,
  start: number,
  end: number,
  tokens: Token[],
  matches: Selection[],
  current: number,
  pair: number[],
  problems: Problem[],
  selection: Selection,
  marks: Mark[],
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
  let di = 0;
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
    while (di < problems.length && problems[di].end <= at) di++;
    const problem = problems[di];
    const token = tokens[ti];
    let stop = Math.min(
      end,
      problem ? (problem.start > at ? problem.start : problem.end) : end,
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
    if (problem && problem.start <= at) kind += " we-problem";
    if (pair.includes(at)) kind += " we-pair";
    const content = text.slice(at, stop);
    // Spaces inside a selection show dots like W Code. The text stays spaces, or wrapping changes.
    if (kind.includes(" we-sel") && content.includes(" "))
      for (const part of content.matchAll(/ +|[^ ]+/g))
        nodes.push(
          <span
            key={at + part.index}
            className={part[0][0] === " " ? kind + " we-ws" : kind}
            data-we-at={at + part.index}
          >
            {part[0]}
          </span>,
        );
    else
      nodes.push(
        kind ? (
          <span key={at} className={kind} data-we-at={at}>
            {content}
          </span>
        ) : (
          content
        ),
      );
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
  problems,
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
  problems: Problem[];
  marks: Mark[];
  selectLine: (line: number, extend: boolean) => void;
}) {
  const { rows, pairs } = useMemo(() => syntax(text, path, starts), [text, path, starts]);
  const pos = head(selection);
  const active = lineAt(starts, pos);
  const empty = selection.start === selection.end;
  const bracket = pairs.has(pos) ? pos : pos - 1;
  const pair = empty && pairs.has(bracket) ? [bracket, pairs.get(bracket)!] : [];
  const from = wrap ? 0 : Math.max(0, Math.floor(top / lineHeight) - 4);
  const to = wrap ? starts.length : Math.min(starts.length, Math.ceil((top + height) / lineHeight) + 4);
  const shown = marks.filter((m) => m.end > starts[from] && m.start < (starts[to] ?? text.length));
  const lines = [];
  for (let i = from; i < to; i++) {
    const start = starts[i],
      end = (starts[i + 1] ?? text.length + 1) - 1;
    // The search bounds remain column-exact. Paint the entire logical row,
    // including empty rows and all of a wrapped line, independently of runs.
    const scoped = scope && start <= scope.end && end >= scope.start;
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
            problems,
            empty ? none : selection,
            shown.filter((m) => m.end > start && m.start < end),
          )}
          {!empty && selection.start <= end && end < selection.end && <span className="we-eol" />}
        </div>
      </div>,
    );
  }
  return (
    <div
      aria-hidden="true"
      className="we-source"
      style={
        {
          width: width + scrollbar,
          "--we-scrollbar": scrollbar + "px",
          transform: "translateY(" + (from * lineHeight - top) + "px)",
        } as CSSProperties
      }
    >
      {lines}
    </div>
  );
});
