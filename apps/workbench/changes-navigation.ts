import {
  useCallback,
  useLayoutEffect,
  useMemo,
  useRef,
  type ClipboardEvent,
  type KeyboardEvent,
  type RefObject,
} from "react";
import {
  footerColumn,
  diffDestination,
  modelOffset,
  modifiedLines,
  movePosition,
  selectedText,
  selectionRange,
  type GoToDiff,
  type Target,
} from "./changes-keys";
import type { Row } from "./changes-patch";
import { caretScrollDelta } from "./changes-layout";
import { selectedCharacters } from "../../packages/editor/goto";
import { detectEol, lineStarts, modelText, normalize } from "../../packages/editor/model";

export type Caret = Target & { text?: string; display?: number };

// One DOM range per modified line avoids selecting hunk buttons, removed
// text and the opposite pane. A syntax token may span either endpoint.
function highlightSelection(pane: HTMLElement, caret: Caret) {
  const selection = selectionRange(caret);
  if (!selection || !CSS.highlights) return;
  const { start, end } = selection;
  const highlight = new Highlight();
  for (const row of pane.querySelectorAll<HTMLElement>("[data-modified-line]")) {
    const line = Number(row.dataset.modifiedLine);
    if (line < start.line || line > end.line) continue;
    const cell = row.querySelector(".patch-line:last-child .patch-text > span");
    if (!cell) continue;
    const range = document.createRange();
    range.selectNodeContents(cell);
    const walker = document.createTreeWalker(cell, NodeFilter.SHOW_TEXT);
    let offset = 1;
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const last = offset + node.textContent!.length;
      if (line === start.line && start.column >= offset && start.column <= last)
        range.setStart(node, start.column - offset);
      if (line === end.line && end.column >= offset && end.column <= last)
        range.setEnd(node, end.column - offset);
      offset = last;
    }
    if (!range.collapsed) highlight.add(range);
  }
  CSS.highlights.set("diff-selection", highlight);
  return () => {
    CSS.highlights.delete("diff-selection");
  };
}

// Measure through syntax tokens, including the empty spans that introduce
// soft wraps. Do not disturb the DOM selection in the underlying editor.
function positionCaret(
  pane: HTMLElement,
  row: Element | null,
  { column, wrapEnd }: Caret,
  reveal?: "move" | "center" | "preview",
) {
  const cell = row?.querySelector<HTMLElement>(".patch-line:last-child .patch-text");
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
  const pan = cell.classList.contains("pan");
  // The pane's scroll event can still be pending after a preview is undone.
  // Measure relative to the transformed text so the offset cancels out.
  const x = rect.height ? rect.left - (pan ? content.getBoundingClientRect().left : box.left) : 0;
  const height = parseFloat(getComputedStyle(cell).lineHeight);
  // The text range starts inside the line box. Scroll to the same visual
  // line as the painted caret, including on soft-wrapped continuations.
  const y = rect.height ? Math.round((rect.top - box.top) / height) * height : 0;
  if (reveal !== "preview") {
    cell.style.setProperty("--caret-x", x + "px");
    cell.style.setProperty("--caret-y", y + "px");
  }
  if (!reveal) return;
  const view = pane.closest<HTMLElement>(".scroll")!;
  const top = box.top + y - view.getBoundingClientRect().top;
  const toolbar = pane.parentElement!.querySelector<HTMLElement>(".patch-file-title")!;
  const delta = caretScrollDelta(
    top,
    height,
    view.clientHeight,
    toolbar.offsetHeight,
    reveal !== "move",
  );
  if (delta) view.scrollTop += delta;
  if (pan) {
    if (x < pane.scrollLeft) pane.scrollLeft = x;
    else if (x > pane.scrollLeft + box.width - 3) pane.scrollLeft = x - box.width + 3;
  }
}

export function useDiffNavigation({
  code,
  text,
  tabSize,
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
  tabSize: number;
  visible: Row[];
  split: boolean;
  columns: number;
  caret?: Caret;
  move?: (position: Caret) => void;
  goToRef?: RefObject<GoToDiff | null>;
  collapsed: boolean;
}) {
  const lines = useMemo(() => modifiedLines(visible, split), [visible, split]);
  const model = useMemo(() => {
    if (text === undefined) return;
    const eol = detectEol(text);
    const value = modelText(normalize(text), eol);
    return { text: value, starts: lineStarts(value), eol };
  }, [text]);
  const source = useMemo(
    () => model ?? { lineText: (line: number) => lines.find((row) => row.line === line)?.text },
    [model, lines],
  );
  const reveal = useRef<"move" | "center" | undefined>(undefined);
  const eol = model?.eol ?? "\n";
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
      const selected = selectedCharacters(selectedText(lines, point), eol);
      move({
        ...point,
        display: footerColumn(target.text, point.column, tabSize),
        selected: selected || undefined,
      });
      return true;
    },
    [code, lines, move, tabSize, eol],
  );
  useLayoutEffect(() => {
    if (!goToRef || !ready) return;
    const destination = (line: number, column: number) => {
      if (!Number.isSafeInteger(column) || column < 1) return;
      const target = lines.find((l) => l.line === line);
      if (target) return { line, column: modelOffset(target.text, column - 1) + 1 };
    };
    const go = (line: number, column = 1) => {
      const point = destination(line, column);
      return !!point && navigate(point, true);
    };
    const resolve = (value: string) => diffDestination(value, source, lines, tabSize);
    const preview = (value: string) => {
      const { target } = resolve(value);
      const pane = code.current;
      const point = target && destination(target.line, target.column);
      if (!point || !pane) return;
      const row = pane.querySelector<HTMLElement>(`[data-modified-line="${point.line}"]`);
      const view = pane.closest<HTMLElement>(".scroll");
      if (!row || !view) return;
      const original = view.scrollTop;
      const left = pane.scrollLeft;
      positionCaret(pane, row, point, "preview");
      row.dataset.previewLine = "true";
      return () => {
        delete row.dataset.previewLine;
        if (row.isConnected) {
          view.scrollTop = original;
          pane.scrollLeft = left;
        }
      };
    };
    goToRef.current = Object.assign(go, { resolve, preview });
    return () => {
      goToRef.current = null;
    };
  }, [goToRef, ready, lines, navigate, source, tabSize]);
  useLayoutEffect(() => {
    if (!ready || !caret || !code.current) return;
    positionCaret(
      code.current,
      code.current.querySelector("[data-current-edit]"),
      caret,
      reveal.current,
    );
    reveal.current = undefined;
    return highlightSelection(code.current, caret);
  }, [ready, code, caret, lines, columns, tabSize]);

  function copy(event: ClipboardEvent<HTMLPreElement>) {
    if (!caret?.anchor || event.target !== event.currentTarget || !document.getSelection()?.isCollapsed)
      return;
    const value = selectedText(lines, caret);
    if (!value) return;
    event.preventDefault();
    event.clipboardData.setData("text/plain", value.replaceAll("\n", eol));
  }

  function keys(event: KeyboardEvent<HTMLPreElement>) {
    if (
      event.target !== event.currentTarget ||
      event.defaultPrevented ||
      !caret ||
      event.altKey ||
      event.nativeEvent.isComposing
    )
      return;
    const control = event.ctrlKey || event.metaKey;
    const selection = selectionRange(caret);
    if (
      selection &&
      !event.shiftKey &&
      !control &&
      ["Escape", "ArrowLeft", "ArrowRight"].includes(event.key)
    ) {
      const point =
        event.key === "Escape" ? caret : event.key === "ArrowLeft" ? selection.start : selection.end;
      event.preventDefault();
      event.stopPropagation();
      navigate({ line: point.line, column: point.column });
      return;
    }
    let pageSize = 1;
    if (event.key === "PageUp" || event.key === "PageDown") {
      const height = event.currentTarget.closest<HTMLElement>(".scroll")!.clientHeight;
      pageSize = Math.max(
        1,
        Math.floor(height / parseFloat(getComputedStyle(event.currentTarget).lineHeight)) - 2,
      );
    }
    const next = movePosition(lines, caret, event.key, columns, control, tabSize, pageSize);
    if (!next) return;
    event.preventDefault();
    if (event.shiftKey) {
      const anchor = caret.anchor ?? { line: caret.line, column: caret.column };
      if (anchor.line !== next.line || anchor.column !== next.column) next.anchor = anchor;
    }
    navigate(next);
  }
  return { keys, copy, navigate: single ? navigate : undefined };
}
