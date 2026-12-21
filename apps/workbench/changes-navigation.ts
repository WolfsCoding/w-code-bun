import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  footerColumn,
  modelOffset,
  modifiedLines,
  movePosition,
  type GoToDiff,
  type Target,
} from "./changes-keys";
import type { Row } from "./changes-patch";
import { resolveGoTo } from "../../packages/editor/goto";
import { lineStarts } from "../../packages/editor/model";

export type Caret = Target & { text?: string; display?: number };

// Measure through syntax tokens, including the empty spans that introduce
// soft wraps. Do not disturb the DOM selection in the underlying editor.
function markCaret(pane: HTMLElement, { column, wrapEnd }: Caret, reveal?: "move" | "center") {
  const cell = pane.querySelector<HTMLElement>("[data-current-edit] .patch-line:last-child .patch-text");
  if (!cell) return;
  const content = cell.firstElementChild!;
  const walker = document.createTreeWalker(content, NodeFilter.SHOW_TEXT);
  const range = document.createRange();
  let remaining = column - 1;
  range.selectNodeContents(content);
  for (let node = walker.nextNode(); node; node = walker.nextNode()) {
    const length = node.textContent!.length;
    range.setStart(node, Math.min(remaining, length));
    if (remaining < length || (wrapEnd && remaining === length)) break;
    remaining -= length;
  }
  range.collapse(true);
  const rect = range.getBoundingClientRect();
  const box = cell.getBoundingClientRect();
  const x = rect.height ? rect.left - box.left : 0;
  const y = rect.height ? rect.top - box.top : 0;
  const height = parseFloat(getComputedStyle(cell).lineHeight);
  cell.style.setProperty("--caret-x", x + (cell.classList.contains("pan") ? pane.scrollLeft : 0) + "px");
  cell.style.setProperty("--caret-y", Math.round(y / height) * height + "px");
  if (!reveal) return;
  const view = pane.closest<HTMLElement>(".scroll")!;
  const top = box.top + y - view.getBoundingClientRect().top;
  const toolbar = pane.parentElement!.querySelector<HTMLElement>(".patch-file-title")!;
  const bottom = view.clientHeight - toolbar.offsetHeight - height;
  if (reveal === "center") view.scrollTop += top - bottom / 2;
  else if (top < 0) view.scrollTop += top;
  else if (top > bottom) view.scrollTop += top - bottom;
  if (cell.classList.contains("pan")) {
    if (x < 0) pane.scrollLeft += x;
    else if (x > box.width - 3) pane.scrollLeft += x - box.width + 3;
  }
}

export function useDiffNavigation({
  code,
  text,
  visible,
  split,
  columns,
  caret,
  move,
  goToRef,
  collapsed,
}: {
  code: RefObject<HTMLPreElement | null>;
  text?: string;
  visible: Row[];
  split: boolean;
  columns: number;
  caret?: Caret;
  move?: (position: Caret) => void;
  goToRef?: RefObject<GoToDiff | null>;
  collapsed: boolean;
}) {
  const lines = useMemo(() => modifiedLines(visible, split), [visible, split]);
  const source = useMemo(
    () =>
      text === undefined
        ? { lineText: (line: number) => lines.find((row) => row.line === line)?.text }
        : { text, starts: lineStarts(text) },
    [text, lines],
  );
  const reveal = useRef<"move" | "center" | undefined>(undefined);
  const single = !!move;
  const ready = single && !collapsed && !!lines.length;
  useLayoutEffect(() => {
    const pane = code.current;
    if (!ready || !pane) return;
    const region = pane.closest<HTMLElement>(".changes-preview")!;
    if (document.activeElement === region) pane.focus({ preventScroll: true });
    return () => {
      if (pane.contains(document.activeElement)) region.focus({ preventScroll: true });
    };
  }, [ready, code]);

  const navigate = useCallback(
    (point: Caret, center = false) => {
      const target = lines.find((l) => l.line === point.line);
      if (!move || !target || !code.current) return false;
      code.current.focus({ preventScroll: true });
      reveal.current = center ? "center" : "move";
      move({ ...point, display: footerColumn(target.text, point.column) });
      return true;
    },
    [code, lines, move],
  );
  useLayoutEffect(() => {
    if (!goToRef || !ready) return;
    const go = (line: number, column = 1) => {
      if (!Number.isSafeInteger(column) || column < 1) return false;
      const target = lines.find((l) => l.line === line);
      if (!target) return false;
      return navigate({ line, column: modelOffset(target.text, column - 1) + 1 }, true);
    };
    const resolve = (value: string) => resolveGoTo(value, source, 2);
    const preview = (value: string) => {
      const { target } = resolve(value);
      if (!target || !code.current) return;
      const row = code.current.querySelector<HTMLElement>(`[data-modified-line="${target.line}"]`);
      const view = code.current.closest<HTMLElement>(".scroll");
      if (!row || !view) return;
      const original = view.scrollTop;
      const top = row.getBoundingClientRect().top - view.getBoundingClientRect().top;
      if (top < 0 || top + row.offsetHeight > view.clientHeight - 36)
        view.scrollTop += top - (view.clientHeight - row.offsetHeight) / 2;
      row.dataset.previewLine = "true";
      return () => {
        delete row.dataset.previewLine;
        if (row.isConnected) view.scrollTop = original;
      };
    };
    goToRef.current = Object.assign(go, { resolve, preview });
    return () => {
      goToRef.current = null;
    };
  }, [goToRef, ready, lines, navigate, source]);
  useLayoutEffect(() => {
    if (!ready || !caret || !code.current) return;
    markCaret(code.current, caret, reveal.current);
    reveal.current = undefined;
  }, [ready, code, caret, lines, columns]);

  function keys(event: KeyboardEvent<HTMLPreElement>) {
    if (
      event.target !== event.currentTarget ||
      event.defaultPrevented ||
      !caret ||
      event.altKey ||
      event.shiftKey ||
      event.nativeEvent.isComposing
    )
      return;
    const next = movePosition(lines, caret, event.key, columns, event.ctrlKey || event.metaKey);
    if (!next) return;
    event.preventDefault();
    navigate(next);
  }
  return { keys, navigate: single ? navigate : undefined };
}
