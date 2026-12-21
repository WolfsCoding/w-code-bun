import type { Row } from "./changes-patch";
import { alignChanges, lineChanges } from "./lineChanges";

export type DiffPosition = { line: number; column: number; selected?: number };

// Size the two gutters from the model, even when only a few hunks are
// rendered. A staged preview only knows the numbered lines in the patch.
export function gutterDigits(
  rows: Row[],
  split: boolean,
  added: number,
  removed: number,
  fileLines?: number,
) {
  let modified = fileLines ?? 0;
  let original = fileLines === undefined ? 0 : fileLines - added + removed;
  for (const { left, right } of rows) {
    original = Math.max(original, left?.old ?? 0);
    modified = Math.max(modified, (split ? right : left)?.next ?? 0);
  }
  return {
    original: Math.max(3, String(original).length),
    modified: Math.max(3, String(modified).length),
  };
}

// The viewport stays on the same numbered line after external edits. The
// modified editor's caret instead follows its text through inserted lines.
export function trackPosition(position: DiffPosition, before: string, after: string): DiffPosition {
  if (before === after) return position;
  const changes = lineChanges(before + "\n", after + "\n");
  let line = position.line;
  if (changes) {
    for (const {
      sides: [old, next],
    } of alignChanges(changes, "all")) {
      if (line < old.start || line >= old.start + old.count) continue;
      line = next.start + Math.min(line - old.start, Math.max(0, next.count - 1));
      break;
    }
  }
  const lines = after.split(/\r?\n/);
  line = Math.min(line, lines.length);
  return { line, column: Math.min(position.column, lines[line - 1].length + 1) };
}

// git.stageChange sets a zero-based Selection at modifiedStartLineNumber.
// Deleted blocks start immediately before the first surviving modified line.
export function afterStage(rows: Row[], split: boolean, hunk: number) {
  const start = rows.findIndex(
    (row) => row.left?.change?.hunk === hunk || row.right?.change?.hunk === hunk,
  );
  if (start < 0) return;
  for (let i = start; i < rows.length && !rows[i].hunk; i++) {
    const line = split ? rows[i].right : rows[i].left;
    if (line?.next !== undefined) return line.next + (line.sign === "+" ? 1 : 0);
  }
}

// W Code groups window resize events within 200ms. A held sash stays in the
// same gesture even when the pointer pauses longer than that.
export function observeDiffWidth(
  pane: HTMLElement,
  measure: (width: number, smoothStart?: number) => void,
) {
  const view = pane.ownerDocument.defaultView!;
  let last: number | undefined;
  let start: number | undefined;
  let pointerDown = false;
  let windowEvents = 0;
  let idle: number | undefined;

  function finish() {
    view.clearTimeout(idle);
    start = undefined;
    windowEvents = 0;
    pointerDown = false;
  }
  function schedule() {
    view.clearTimeout(idle);
    if (!pointerDown) idle = view.setTimeout(finish, 200);
  }
  function down() {
    pointerDown = true;
    view.clearTimeout(idle);
  }
  function resize() {
    // The W Code workbench lays out the editor before the diff widget
    // counts this window event. A two-step 900 -> 901 -> 1200 stays split.
    update();
    windowEvents++;
    schedule();
  }
  function update() {
    const width = pane.clientWidth;
    if (!width || last === width) return;
    if (last !== undefined) {
      start ??= last;
      schedule();
    }
    last = width;
    measure(width, pointerDown || windowEvents > 1 ? start : undefined);
  }

  const events = new AbortController();
  const options = { capture: true, signal: events.signal };
  view.addEventListener("pointerdown", down, options);
  view.addEventListener("pointerup", finish, options);
  view.addEventListener("pointercancel", finish, options);
  view.addEventListener("blur", finish, { signal: events.signal });
  view.addEventListener("resize", resize, { signal: events.signal });
  const observer = new ResizeObserver(update);
  observer.observe(pane);
  update();
  return () => {
    events.abort();
    observer.disconnect();
    finish();
  };
}

export type AutomaticLayout = "narrow" | "wide" | "temporary";
export function automaticLayout(
  previous: AutomaticLayout | undefined,
  width: number,
  smoothStart?: number,
): AutomaticLayout {
  if (width <= 900) return "narrow";
  // The temporary inline view outlives the gesture. A fresh comparison,
  // choosing Auto again or returning to a narrow width clears it.
  if (previous === "temporary" || (smoothStart !== undefined && smoothStart <= 900)) return "temporary";
  return "wide";
}
// The modified range starts at the first replacement/addition, or the
// surviving line after a deletion. Its end is column one of the next line.
export function firstChangeRange(rows: Row[], split: boolean) {
  const start = rows.findIndex((row) => row.left?.change || row.right?.change);
  if (start < 0) return;
  for (let i = start; i < rows.length; i++) {
    const line = split ? rows[i].right : rows[i].left;
    if (rows[i].hunk) return;
    if (line?.next === undefined) continue;
    let end = i;
    while (end < rows.length && (rows[end].left?.change || rows[end].right?.change)) end++;
    return { active: i, end };
  }
}

export function revealOffset(firstTop: number, endTop: number, lineHeight: number, height: number) {
  const bottom = endTop + lineHeight;
  if (bottom - firstTop > height) return firstTop;
  return Math.max(0, Math.floor((firstTop + bottom - height) / 2));
}

// W Code truncates the centered scroll offset, leaving the extra pixel
// above the line. Keep the whole line clear of our sticky actions as well.
export function caretScrollDelta(
  top: number,
  lineHeight: number,
  height: number,
  toolbarHeight: number,
  center: boolean,
) {
  const bottom = Math.max(0, height - toolbarHeight - lineHeight);
  const target = center ? Math.ceil((height - lineHeight) / 2) : top;
  return top - Math.max(0, Math.min(target, bottom));
}
