import { useLayoutEffect, useMemo, useState } from "react";
import { unchangedEdges, type Selection } from "./model";

// A selection ending at column one excludes that last line. After trimming
// it, only selections that still span multiple lines expand to complete lines.
export function selectionScope(text: string, { start, end }: Selection): Selection | undefined {
  if (text[end - 1] === "\n") end--;
  if (end <= start) return;
  const newline = text.indexOf("\n", start);
  if (newline >= 0 && newline < end) {
    start = start ? text.lastIndexOf("\n", start - 1) + 1 : 0;
    const next = text.indexOf("\n", end);
    end = next < 0 ? text.length : next;
  }
  return { start, end };
}

function trackScope(before: string, after: string, range: Selection): Selection {
  const { start, end } = range;
  const shift = after.length - before.length;
  // Edits inside the range include replacements at either boundary. Checking
  // the outside text also handles adjacent identical matches and their undo.
  if (
    end + shift >= start &&
    after.startsWith(before.slice(0, start)) &&
    after.endsWith(before.slice(end))
  )
    return { start, end: end + shift };
  const { at, suffix } = unchangedEdges(before, after);
  const removedEnd = before.length - suffix;
  if (removedEnd <= start) return { start: start + shift, end: end + shift };
  if (at >= end) return range;
  return { start: Math.min(start, at), end: Math.max(end, removedEnd) + shift };
}

export function useFindScope(text: string, initial?: Selection) {
  const [anchor, setAnchor] = useState(() => initial && { text, range: initial });
  const scope = useMemo(() => {
    if (!anchor || anchor.text === text) return anchor?.range;
    return trackScope(anchor.text, text, anchor.range);
  }, [text, anchor]);
  useLayoutEffect(() => {
    if (scope && anchor?.text !== text) setAnchor({ text, range: scope });
  }, [scope, anchor, text]);
  return { scope, setScope: (range?: Selection) => setAnchor(range && { text, range }) };
}
