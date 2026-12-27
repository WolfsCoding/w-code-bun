import {
  Fragment,
  memo,
  useCallback,
  useEffect,
  useLayoutEffect,
  useMemo,
  useRef,
  useState,
  type ReactNode,
  type RefObject,
  type CSSProperties,
  type Dispatch,
  type MouseEvent as ReactMouseEvent,
  type SetStateAction,
} from "react";
import {
  ChevronDown,
  ChevronRight,
  EyeOff,
  FileDiff,
  FileSymlink,
  MessageSquarePlus,
  Minus,
  Pilcrow,
  Plus,
  X,
} from "@w-code/icons";
import type { PreferencePatch, Preferences } from "@w-code/preferences";
import { codexCounts } from "@w-code/agents/lineCounts";
import type { Attachment, GitEntry, GitScope, Repo, Repository } from "@w-code/contracts";
import { detectEol, detectIndentation } from "@w-code/editor/model";
import { hunkId, textHunks } from "@w-code/workspace/git-hunks";
import { useWorkspace } from "../app/workspace";
import { Checkbox } from "../ui/Checkbox";
import { patchCode, withContext, type Run } from "./code";
import { activeGuide, guideLevels } from "./guides";
import {
  afterStage,
  firstChangeRange,
  gutterDigits,
  revealOffset,
  trackPosition,
  type DiffPosition,
} from "./layout";
import {
  hunkPreviews,
  parsePatch,
  rangeChanges,
  shownSelection,
  whitespacePreview,
  type Selection,
  type ChangePosition,
  type Line,
} from "./patch";
import { wrapLine } from "./wrap";
import {
  anchorOf,
  commentAttachment,
  commentRange,
  rowOf,
  type Anchor,
  type LineComment,
} from "./comments";
import { CommentBox } from "./CommentBox";
import { useDiffFiles } from "./useDiffFiles";
import { useDiffLayout } from "./useDiffLayout";
import { useDiffNavigation, type Caret } from "./navigation";
import { selectionRange, type GoToDiff } from "./keys";

export type DiffMetadata = { indentation: string; eol?: "LF" | "CRLF" };
export type Review = {
  scope: GitScope;
  /** Shows what a turn recorded instead. Empty for the latest turn. */
  turn?: string;
  /** Automatic review leaves focus in the conversation. */
  proactive?: boolean;
  /** Starts with one tool call of the turn. */
  step?: string;
  /** The file of the turn to show first. */
  file?: string;
  /** The repository inside the workspace the files belong to, when it is not the workspace's own. */
  repository?: Repository;
  path?: string;
  buffer?: object;
  refresh: () => Promise<void>;
  error: (error: unknown) => void;
};
type HunkControl = {
  pending: boolean;
  apply?: (
    path: string,
    patch: NonNullable<ReturnType<typeof textHunks>>,
    target: number | Selection,
    stageLine?: number,
  ) => void;
};
type ScrollPosition = { top: number; line?: number; offset: number };
// W Code hides whitespace-only changes by default. The
// raw rows are the Git patch, the only view that stages a whole hunk while
// the other one hides an edit in it.
type Whitespace = {
  show: boolean;
  raw: boolean;
  setShow: (show: boolean) => void;
  setRaw: (raw: boolean) => void;
};
/** Something said about a line, shown under it. */
export type DiffNote = { id: string; at: Anchor; view: ReactNode };
/** Files and patches that do not come from the repository. Nothing can be staged. */
type GivenDiff = {
  title: string;
  /** Names the diff to the agent in a comment. */
  source: string;
  files: GitEntry[];
  patches: ReadonlyMap<string, string>;
  /** What to say without files. */
  empty: string;
  aside?: (path: string) => ReactNode;
};
const clean = () => false;
type LineControl = {
  selection?: Selection;
  disabled: boolean;
  toggle: (change: ChangePosition, shift: boolean) => void;
};
type Props = {
  review: Review;
  given?: GivenDiff;
  repo: Repo;
  revision: number;
  open: (path: string, line?: number) => void;
  dirty: (path: string) => boolean;
  close: () => void;
  /** Adds a comment on lines of the diff to the next message. */
  comment?: (comment: Attachment) => void;
  onPositionChange?: (position: DiffPosition | null) => void;
  onMetadataChange?: (metadata: DiffMetadata | null) => void;
  goToRef?: RefObject<GoToDiff | null>;
  preferences: Pick<Preferences, "diffLayout" | "hideWhitespace" | "diffFiles" | "wrapDiff">;
  save: (patch: PreferencePatch) => void;
};

// CSS-generated line breaks keep copied text and Git line numbers intact.
function renderCode(text: string, runs: Run[] | undefined, breaks: number[]) {
  if (!runs && !breaks.length) return text || " ";
  const nodes: ReactNode[] = [];
  let at = 0,
    index = 0;
  for (const run of runs ?? [{ text }]) {
    const end = at + run.text.length;
    if (at === end && !run.rest) nodes.push(<span key={"empty" + at} data-inline="empty" />);
    while (at < end) {
      if (breaks[index] === at) {
        nodes.push(<span key={"wrap" + at} className="patch-break" aria-hidden />);
        index++;
      }
      const stop = Math.min(end, breaks[index] ?? end);
      const content = text.slice(at, stop);
      nodes.push(
        run.kind || run.changed ? (
          <span
            key={at}
            className={run.kind ? "we-" + run.kind : undefined}
            data-inline={run.changed || undefined}
          >
            {content}
          </span>
        ) : (
          content
        ),
      );
      at = stop;
    }
  }
  if (!text) nodes.push(" ");
  return nodes;
}

// The prefix spans syntax tokens and empty visual wrap markers. Measuring
// its UTF-16 length leaves the source editor selection alone.
function clickColumn(event: ReactMouseEvent<HTMLElement>, length: number) {
  const { currentTarget: cell, clientX, clientY } = event;
  const doc = cell.ownerDocument;
  const point = doc.caretPositionFromPoint?.(clientX, clientY);
  const range = point ? undefined : doc.caretRangeFromPoint?.(clientX, clientY);
  const node = point?.offsetNode ?? range?.startContainer;
  if (!node || !cell.contains(node)) return;
  const prefix = doc.createRange();
  prefix.selectNodeContents(cell);
  prefix.setEnd(node, point?.offset ?? range!.startOffset);
  return Math.min(length, prefix.toString().length) + 1;
}

const Cell = memo(function Cell({
  line,
  side,
  control,
  code,
  action,
  columns,
  tabSize,
  move,
  guides,
  activeGuide,
  add,
}: {
  line?: Line;
  side?: "left" | "right";
  control?: LineControl;
  code?: Run[];
  action?: ReactNode;
  columns?: number;
  tabSize: number;
  move?: (position: DiffPosition) => void;
  /** Columns of guides on a blank line, and the column of the bright guide. */
  guides?: number;
  activeGuide?: number;
  /** Offers a comment. The diff around it takes the click. */
  add?: boolean;
}) {
  if (!line) return <div className="patch-empty" />;
  const { change } = line;
  const selected = change && control?.selection?.hunks.get(change.hunk)?.has(change.index);
  const label = line.sign === "+" ? "Select added line " + line.next : "Select removed line " + line.old;
  // Keep the existing plain-text fallback for minified lines. Generating a
  // DOM marker per column in a narrow pane could otherwise stall the UI.
  const wrap = columns && columns > 2 && line.text.length <= 8000;
  const { indent, breaks } = wrap ? wrapLine(line.text, columns, tabSize) : { indent: 0, breaks: [] };
  const sign = line.sign === "-" ? "−" : line.sign;
  // A line changed from its first column through its line break fills the row.
  const whole = line.whole || (code?.at(-1)?.rest && code.every((run) => run.changed));
  return (
    <div
      className="patch-line"
      data-sign={line.sign}
      data-selected={selected}
      data-whole={whole}
      // Only W Code's alignment marks this line, so it has no checkbox.
      data-tip={
        control && !change && line.sign !== " "
          ? "Git records this change on another line. Show the raw Git patch to stage it."
          : undefined
      }
    >
      {!side && <span className="patch-gutter">{action}</span>}
      <span className="patch-select">
        {control && change && (
          <Checkbox
            size="sm"
            aria-label={label}
            data-tip={label + " · Shift+click to select a range in this file"}
            checked={!!selected}
            disabled={control.disabled}
            onChange={(event) => control.toggle(change, (event.nativeEvent as MouseEvent).shiftKey)}
          />
        )}
        {add && !control && (side !== "left" || line.sign === "-") && (
          <button
            className="patch-add"
            data-tip="Comment on this line. Shift+click to include more lines."
            aria-label={
              "Comment on " + (line.sign === "-" ? "removed line " + line.old : "line " + line.next)
            }
          />
        )}
      </span>
      {side !== "right" && <span data-number={line.old} />}
      {side !== "left" && <span data-number={line.next} />}
      <span
        className="patch-sign"
        data-number={change ? sign + ("\n" + sign).repeat(breaks.length) : sign}
      />
      <span
        className={
          "patch-text" + (wrap ? " measured" : "") + (side && columns === undefined ? " pan" : "")
        }
        onClick={
          move && line.next
            ? (event) => {
                const column = clickColumn(event, line.text.length);
                if (column) move({ line: line.next!, column });
              }
            : undefined
        }
        style={
          indent || guides || activeGuide !== undefined
            ? ({
                "--indent": (indent || guides || 0) + "ch",
                "--guide-active": activeGuide === undefined ? undefined : activeGuide + "ch",
              } as CSSProperties)
            : undefined
        }
      >
        <span>{renderCode(line.text, code, breaks)}</span>
      </span>
    </div>
  );
});

export function FilePatch({
  entry,
  given,
  title = "",
  draft,
  write,
  comment,
  compose,
  notes,
  aside,
  bare,
  scope = "unstaged",
  split,
  wrapOriginal,
  wrapModified,
  open,
  dirty = clean,
  pending = false,
  apply,
  toolbar,
  whitespace,
  position,
  caret,
  setCaret,
  goToRef,
  onMetadataChange,
  collapsed = false,
  collapse,
}: Partial<Pick<Props, "open" | "dirty">> &
  Pick<Props, "goToRef" | "onMetadataChange"> &
  Partial<HunkControl> & {
    collapsed?: boolean;
    collapse?: (collapsed: boolean) => void;
    entry: GitEntry;
    /** The patch, when it does not come from the repository in the workspace. */
    given?: string;
    title?: string;
    /** The comment being written, on any file. It outlives the refreshes that remount this. */
    draft?: LineComment;
    write?: (comment?: LineComment) => void;
    comment?: Props["comment"];
    /** Writes the comment some other way than into the next message. */
    compose?: (comment: LineComment) => ReactNode;
    notes?: DiffNote[];
    /** More about the file, at the end of its title. */
    aside?: ReactNode;
    /** Leaves the title out. */
    bare?: boolean;
    scope?: GitScope;
    split: boolean;
    wrapOriginal: boolean;
    wrapModified: boolean;
    toolbar?: ReactNode;
    whitespace?: Whitespace;
    position?: RefObject<ScrollPosition | null>;
    caret?: Caret;
    setCaret?: Dispatch<SetStateAction<Caret | undefined>>;
  }) {
  const ws = useWorkspace();
  const [patch, setPatch] = useState("");
  const [context, setContext] = useState<string>();
  const [tabSize, setTabSize] = useState(() => detectIndentation("", entry.path).tabSize);
  const [fileLines, setFileLines] = useState<number>();
  const [message, setMessage] = useState(entry.unavailable || "Loading changes…");
  const [limit, setLimit] = useState(2000);
  const [columns, setColumns] = useState([0, 0]);
  const [selected, select] = useState<Selection>();
  const root = useRef<HTMLElement>(null);
  const code = useRef<HTMLPreElement>(null);
  const { path, from, unavailable, deleted } = entry;
  const single = !!toolbar;
  const showContext = single && scope === "unstaged" && entry.status === "M" && !deleted && !from;
  // Folded headers can all fit on screen. Defer the full patch until its
  // expanded placeholder intersects the viewport, even after Expand all.
  const deferred = collapsed && given !== undefined;
  const summary = useMemo(
    () => (deferred && !patch && given?.includes("@@") ? codexCounts("update", given) : undefined),
    [deferred, patch, given],
  );
  useEffect(() => {
    if (unavailable || deferred) return;
    let active = true;
    const observer = new IntersectionObserver(
      ([event]) => {
        if (!event.isIntersecting || !active) return;
        observer.disconnect();
        (given !== undefined ? Promise.resolve(given) : ws.call("diff", path, scope, from))
          .then(async (data) => {
            if (active && single && !deleted && data.includes("\n@@ ") && scope === "staged") {
              // The index can differ from both disk and the open editor buffer.
              void ws
                .call("indexIndentation", path)
                .then((indentation) => {
                  if (active && indentation) {
                    setTabSize(indentation.tabSize);
                    onMetadataChange?.({ indentation: indentation.label });
                  }
                })
                .catch(() => {}); // Missing metadata must not hide an otherwise valid patch.
            }
            if (active && single && !deleted && scope === "unstaged" && data.includes("\n@@ ")) {
              const file = await ws.call("read", path).catch(() => undefined);
              if (active && file) {
                const indentation = detectIndentation(file.text, path);
                setTabSize(indentation.tabSize);
                onMetadataChange?.({
                  indentation: indentation.label,
                  eol: detectEol(file.text) === "\r\n" ? "CRLF" : "LF",
                });
              }
              if (active && file && showContext) {
                // Keep the length for sparse previews without retaining large files.
                let count = 1;
                for (let i = file.text.indexOf("\n"); i >= 0; i = file.text.indexOf("\n", i + 1))
                  count++;
                setFileLines(count);
                if (file.text.length <= 80_000) setContext(file.text);
              }
            }
            if (!active) return;
            setPatch(data);
            setMessage("No text changes.");
          })
          .catch((e) => {
            if (active) setMessage(e.message);
          });
      },
      { rootMargin: "200px" },
    );
    observer.observe(root.current!);
    return () => {
      active = false;
      observer.disconnect();
      onMetadataChange?.(null);
    };
  }, [path, given, scope, from, unavailable, deferred, showContext, single, deleted, onMetadataChange]);
  // Without its height every file of a long list would be in view at once, and all would render.
  const waiting =
    given &&
    !patch &&
    `calc(${Math.min(given.split("\n").length, limit)} * (var(--code-size, 13px) + 5px))`;
  const parts = useMemo(() => textHunks(entry, patch), [entry, patch]);
  const show = !!whitespace?.show;
  // The notes are new with every render. Only their lines matter to the rows.
  const noted = JSON.stringify(notes?.map((note) => note.at) ?? []);
  const { rows, added, removed, metadata, expanded, trimmed, raw } = useMemo(() => {
    const parsed = parsePatch(patch, split);
    const full = parts && context !== undefined ? withContext(parsed.rows, context, split) : undefined;
    const at: Anchor[] = JSON.parse(noted);
    const trimmed = full
      ? whitespacePreview(full, split, show)
      : !single && whitespace && !show
        ? hunkPreviews(parsed.rows, split, (hunk) => at.some((anchor) => rowOf(hunk, anchor) >= 0))
        : undefined;
    // The raw patch is only a choice while something is hidden.
    const raw = !!trimmed && !!whitespace?.raw;
    const rows = (raw ? undefined : trimmed?.rows) ?? full ?? parsed.rows;
    const count = (sign: string) =>
      rows.filter((row) => row.left?.sign === sign || row.right?.sign === sign).length;
    return {
      ...parsed,
      ...(trimmed && !raw ? { added: count("+"), removed: count("-") } : undefined),
      rows,
      expanded: !!full,
      trimmed,
      raw,
    };
  }, [patch, split, context, !!parts, single, show, !!whitespace, whitespace?.raw, noted]);
  const projected = !!trimmed && !raw;
  // The raw and whitespace views show different Git lines. A line ticked in
  // one of them is not selected in a view that does not show it.
  const selection = useMemo(() => shownSelection(selected, rows), [selected, rows]);
  const visible = useMemo(() => rows.slice(0, limit), [rows, limit]);
  const digits = useMemo(
    () => gutterDigits(rows, split, added, removed, fileLines),
    [rows, split, added, removed, fileLines],
  );
  const codeByLine = useMemo(
    () => patchCode(visible, path, split, (expanded || projected) && !show && !raw),
    [visible, path, split, expanded, projected, show, raw],
  );
  // Measure each code column independently. Only unwrapped text pans with
  // the scrollbar, so the gutters and a wrapped opposite column stay fixed.
  useLayoutEffect(() => {
    const pane = code.current;
    if (!pane) return;
    const unit = pane.querySelector<HTMLElement>(".patch-unit")!;
    const cells = [".patch-line:first-child", ".patch-line:last-child"].map((selector) =>
      pane.querySelector<HTMLElement>(selector + " .patch-text"),
    );
    const sync = () => pane.style.setProperty("--patch-offset", -pane.scrollLeft + "px");
    const measure = () => {
      const ch = unit.getBoundingClientRect().width;
      if (!ch) return;
      const counts = cells.map((cell, index) => {
        if (!cell || (!split && index === 1) || cell.classList.contains("pan")) return 0;
        const width =
          cell.getBoundingClientRect().width - parseFloat(getComputedStyle(cell).paddingRight);
        return Math.max(1, Math.floor(width / ch));
      });
      setColumns((prev) => (prev[0] === counts[0] && prev[1] === counts[1] ? prev : counts));
      if (!split) return;
      let extra = 0;
      for (const text of pane.querySelectorAll<HTMLElement>(".patch-text.pan")) {
        extra = Math.max(extra, text.firstElementChild!.scrollWidth - text.clientWidth);
      }
      pane.style.setProperty("--patch-extra", extra + "px");
      sync();
    };
    const observer = new ResizeObserver(measure);
    observer.observe(pane);
    observer.observe(unit);
    for (const cell of cells) if (cell) observer.observe(cell);
    pane.addEventListener("scroll", sync);
    measure();
    return () => {
      observer.disconnect();
      pane.removeEventListener("scroll", sync);
    };
  }, [split, wrapOriginal, wrapModified, rows, collapsed, limit, !!parts]);
  const staged = scope === "staged";
  const action = staged ? "Unstage Hunk" : "Stage Hunk";
  const disabled = pending || dirty(path);
  function toggle(point: ChangePosition, shift: boolean) {
    if (disabled) return;
    const hunks = new Map<number, Set<number>>();
    selection?.hunks.forEach((lines, hunk) => hunks.set(hunk, new Set(lines)));
    const range = shift && selection ? rangeChanges(rows, selection.anchor, point) : [point];
    for (const { hunk, index } of range) {
      const lines = hunks.get(hunk) ?? new Set<number>();
      if (!shift && lines.has(index)) lines.delete(index);
      else lines.add(index);
      if (lines.size) hunks.set(hunk, lines);
      else hunks.delete(hunk);
    }
    const count = [...hunks.values()].reduce((total, lines) => total + lines.size, 0);
    select(count ? { anchor: point, hunks, count } : undefined);
  }
  const control = useMemo(
    () => (apply && parts ? { selection, disabled, toggle } : undefined),
    [!!apply, parts, selection, disabled, rows],
  );
  function hunkButton(index?: number) {
    if (!apply || !parts || index === undefined || !parts.hunks[index]) return;
    // Staging this hunk whole would stage something else than the view shows.
    if (projected && trimmed.hunks.has(index))
      return (
        <button
          className="patch-hidden"
          aria-label="Hidden changes in this hunk"
          data-tip={
            (trimmed.hidden && trimmed.hunks.get(index)
              ? trimmed.hidden + " changes in this hunk are hidden."
              : "This hunk is shown differently from the Git patch.") +
            " Show the raw Git patch to " +
            (staged ? "unstage" : "stage") +
            " the hunk."
          }
          onClick={() => whitespace?.setRaw(true)}
        >
          <EyeOff />
        </button>
      );
    return (
      <button
        aria-label={action}
        disabled={disabled || !!selection}
        data-tip={
          dirty(path)
            ? "Save edits before changing this hunk."
            : selection
              ? "Clear the selection to change a whole hunk."
              : action
        }
        onClick={() => {
          // The button is disabled while applying, then removed on refresh.
          // Hand focus back before either step can drop it on the document.
          if (single) code.current?.focus({ preventScroll: true });
          apply(path, parts, index, !staged && expanded ? afterStage(rows, split, index) : undefined);
        }}
      >
        {staged ? <Minus /> : <Plus />}
        <span>{action}</span>
      </button>
    );
  }
  const first = rows.find((row) => row.left?.sign === "+" || row.right?.sign === "+");
  const range = useMemo(() => firstChangeRange(rows, split), [rows, split]);
  // W Code leaves the caret on the first line when it has no change to reveal.
  const firstLine = range
    ? (split ? rows[range.active].right : rows[range.active].left)?.next
    : projected && trimmed.plain
      ? 1
      : undefined;
  const text = expanded ? context : undefined;
  useLayoutEffect(() => {
    if (!firstLine || !setCaret) return;
    setCaret((previous) => {
      if (
        !previous ||
        (!expanded && !visible.some((row) => (split ? row.right : row.left)?.next === previous.line))
      )
        return { line: firstLine, column: 1, text };
      if (text === undefined || previous.text === text) return previous;
      const next = previous.text === undefined ? previous : trackPosition(previous, previous.text, text);
      return { ...next, text };
    });
  }, [firstLine, text, setCaret, expanded, visible, split]);
  const move = useCallback((point: Caret) => setCaret?.({ ...point, text }), [setCaret, text]);
  // Guides need every line of the file, so only a full preview has blocks.
  const current = caret?.line ?? firstLine;
  const guideLines = useMemo(() => {
    if (!expanded) return;
    const lines: string[] = [];
    for (const row of rows) {
      const line = split ? row.right : row.left;
      if (line?.next && line.sign !== "-") lines[line.next - 1] = line.text;
    }
    const levels = guideLevels(
      Array.from(lines, (line) => line ?? ""),
      tabSize,
    );
    return { levels, lines };
  }, [expanded, rows, split, tabSize]);
  const block = useMemo(
    () => (guideLines && current ? activeGuide(guideLines.levels, current) : undefined),
    [guideLines, current],
  );
  function guide(line?: Line) {
    const number = line?.sign === "-" ? undefined : line?.next;
    if (!guideLines || !number) return;
    return {
      guides: guideLines.lines[number - 1]?.trim() ? undefined : guideLines.levels[number - 1] * tabSize,
      activeGuide:
        block && number >= block.start && number <= block.end ? (block.level - 1) * tabSize : undefined,
    };
  }
  const { keys, copy, navigate } = useDiffNavigation({
    code,
    text,
    tabSize,
    visible,
    split,
    collapsed,
    caret,
    goToRef,
    columns: split ? (wrapModified ? columns[1] : 0) : columns[0],
    move: setCaret && move,
  });
  const own = draft?.path === path ? draft : undefined;
  const drafted = own && commentRange(rows, own.start, own.end, split);
  const ends = drafted && [rowOf(rows, drafted.start), rowOf(rows, drafted.end)];
  /** Starts the comment on these lines. What was already written moves along. */
  function commentOn(start: LineComment["start"], end = start) {
    const range = commentRange(rows, start, end, split);
    if (range) write?.({ path, ...range, text: draft?.text ?? "" });
  }
  const commentable = !!(comment || compose) && !!write;
  function commentAt(event: ReactMouseEvent) {
    const target = event.target as HTMLElement;
    if (
      !commentable ||
      !target.matches(".patch-line [data-number]:not(.patch-sign), .patch-line .patch-add")
    )
      return;
    const row = target.closest<HTMLElement>(".patch-row")!;
    const column = split ? (row.firstElementChild!.contains(target) ? "left" : "right") : undefined;
    const line = rows[Number(row.dataset.row)][column ?? "left"];
    const anchor = line && anchorOf(line, column);
    if (!anchor) return;
    commentOn(event.shiftKey && own ? own.start : anchor, anchor);
  }
  const commentBox =
    own && compose ? (
      <div className="patch-note">{compose(own)}</div>
    ) : (
      own &&
      comment &&
      write && (
        <CommentBox
          comment={own}
          change={(text) => write({ ...own, text })}
          add={() => {
            comment(commentAttachment(own, title));
            write(undefined);
          }}
          cancel={() => write(undefined)}
        />
      )
    );
  const notesAt = new Map<number, DiffNote[]>();
  for (const note of notes ?? []) {
    const row = rowOf(rows, note.at);
    if (row >= 0) notesAt.set(row, [...(notesAt.get(row) ?? []), note]);
  }
  // Wait for the wrapping pass before measuring. A layout switch or a
  // selection rerender must not navigate away from the user's scroll position.
  const measured = split
    ? (!wrapOriginal || !!columns[0]) && (!wrapModified || !!columns[1])
    : !!columns[0] && !columns[1];
  useLayoutEffect(() => {
    if (!position || !measured || !code.current) return;
    const scroller = root.current!.parentElement!;
    if (!expanded || !range) {
      // Compact patches omit unchanged lines. Preserve the viewport even
      // when the entire hunk under it disappears on stage or unstage.
      if (position.current) scroller.scrollTop = position.current.top;
      return () => {
        position.current = { top: scroller.scrollTop, offset: 0 };
      };
    }
    const lines = code.current.querySelectorAll<HTMLElement>(".patch-row");
    const active = lines[range.active];
    if (!active) return;
    const origin = scroller.getBoundingClientRect().top - scroller.scrollTop;
    const y = (line: HTMLElement) => line.getBoundingClientRect().top - origin;
    const last = lines[range.end] ?? lines[lines.length - 1];
    const lineHeight = parseFloat(getComputedStyle(code.current).lineHeight);
    // Keep the first visible modified line in place across reflow. Inside
    // a deleted block there is no modified line, so retain the pixel offset.
    const anchors = visible.map((row, i) => ({
      line: (split ? row.right : row.left)?.next,
      top: y(lines[i]),
    }));
    const saved = position.current;
    // The comparison owns this anchor. Staging a hunk or reloading a
    // changed file replaces the patch without opening a new comparison.
    if (saved) {
      const anchor = saved.line && anchors.find((a) => a.line === saved.line);
      scroller.scrollTop = anchor ? anchor.top + saved.offset : saved.top;
    } else {
      scroller.scrollTop = revealOffset(y(active), y(last), lineHeight, scroller.clientHeight);
    }
    return () => {
      const top = scroller.scrollTop;
      const anchor = anchors.findLast((a) => a.top <= top);
      position.current = { top, line: anchor?.line, offset: top - (anchor?.top ?? 0) };
    };
  }, [expanded, position, range, measured, collapsed, visible, split, columns]);
  return (
    <article
      ref={root}
      className={"patch-file" + (single ? " patch-single" : "")}
      aria-label={path}
      data-path={path}
    >
      <div className="row patch-file-title" hidden={bare}>
        <button className="fill" aria-expanded={!collapsed} onClick={() => collapse?.(!collapsed)}>
          {collapsed ? <ChevronRight /> : <ChevronDown />}
          <span className="clip" data-tip={path}>
            {from && from + " → "}
            {path}
            {single && ` (${title})`}
          </span>
          {(rows.length > 0 || summary) && (
            <>
              <span className="patch-added">+{summary?.added ?? added}</span>
              <span className="patch-removed">−{summary?.removed ?? removed}</span>
            </>
          )}
        </button>
        {open && !deleted && !unavailable && (
          <button
            data-tip
            aria-label="Open File"
            onClick={() => open(path, first?.right?.next ?? first?.left?.next)}
          >
            <FileSymlink />
          </button>
        )}
        {single && comment && current !== undefined && rows.length > 0 && !collapsed && (
          <button
            data-tip="Comment on Line, or click a line number"
            aria-label="Comment on Line"
            onClick={() => {
              const range = caret && selectionRange(caret);
              commentOn(
                { side: "new", line: range?.start.line ?? current },
                { side: "new", line: range?.end.line ?? current },
              );
            }}
          >
            <MessageSquarePlus />
          </button>
        )}
        {apply && parts && selection && !collapsed && (
          <div className="patch-selection row">
            <span aria-live="polite">
              {selection.count} selected
              {selection.hunks.size > 1 && " · " + selection.hunks.size + " hunks"}
            </span>
            <button disabled={disabled} onClick={() => apply(path, parts, selection)}>
              {staged ? <Minus /> : <Plus />}
              {staged ? "Unstage Selected Lines" : "Stage Selected Lines"}
            </button>
            <button
              data-tip
              aria-label="Clear selection"
              disabled={pending}
              onClick={() => select(undefined)}
            >
              <X />
            </button>
          </div>
        )}
        {whitespace && trimmed && !collapsed && (single || apply) && (
          <button
            className="patch-raw"
            data-tip={
              raw
                ? "Hide whitespace and line ending changes again"
                : (trimmed.hidden
                    ? trimmed.hidden + " changes are hidden."
                    : "Some changes are shown differently from the Git patch.") +
                  " Stage hunks or lines from the raw Git patch."
            }
            onClick={() => whitespace.setRaw(!raw)}
          >
            {raw ? "Hide Raw Changes" : "Show Raw Changes"}
          </button>
        )}
        {whitespace && expanded && !collapsed && (
          <button
            aria-pressed={show}
            disabled={raw}
            data-tip
            aria-label="Include whitespace changes"
            onClick={() => whitespace.setShow(!show)}
          >
            <Pilcrow />
          </button>
        )}
        {single && whitespace && projected && trimmed.plain && trimmed.whitespace && !collapsed && (
          <button
            className="patch-whitespace"
            onClick={() => {
              code.current?.focus({ preventScroll: true });
              whitespace.setShow(true);
            }}
          >
            Show Whitespace Differences
          </button>
        )}
        {aside}
        {toolbar}
      </div>
      {!collapsed && (
        <>
          {dirty(path) && given === undefined && (
            <p className="muted">Unsaved editor changes are excluded.</p>
          )}
          {!rows.length ? (
            <p className="muted" style={waiting ? { height: waiting } : undefined}>
              {projected
                ? `Only ${(trimmed.hidden ?? "whitespace").toLowerCase()} changes, which are hidden.`
                : metadata.join(" · ") || message}
            </p>
          ) : (
            <pre
              ref={code}
              style={
                {
                  "--old-number-width": digits.original + "ch",
                  "--new-number-width": digits.modified + "ch",
                  "--tab": tabSize,
                  tabSize,
                } as CSSProperties
              }
              data-selection={!!selection || undefined}
              data-text-selection={!!caret?.anchor || undefined}
              tabIndex={single || split ? 0 : undefined}
              onKeyDown={single ? keys : undefined}
              onCopy={single ? copy : undefined}
              aria-label={single ? "Modified text" : undefined}
              className={split ? "patch-code split" : "patch-code"}
              data-expanded={expanded || undefined}
              data-comments={commentable || undefined}
              onClick={commentAt}
            >
              <span className="patch-unit" aria-hidden />
              {!drafted && commentBox}
              {visible.map(({ left, right, hunk, hunkIndex }, i) =>
                hunk ? (
                  <div className="patch-hunk row" key={i}>
                    <span className="fill">{hunk}</span>
                    {hunkButton(hunkIndex)}
                  </div>
                ) : (
                  <Fragment key={i}>
                    <div
                      className="patch-row"
                      data-row={i}
                      data-commented={(ends && i >= ends[0] && i <= ends[1]) || undefined}
                      data-modified-line={(split ? right : left)?.next}
                      tabIndex={split ? undefined : -1}
                      data-first-edit={range?.active === i || undefined}
                      data-current-edit={
                        (caret ? (split ? right : left)?.next === caret.line : range?.active === i) ||
                        undefined
                      }
                    >
                      <Cell
                        line={left}
                        tabSize={tabSize}
                        control={control}
                        side={split ? "left" : undefined}
                        move={split ? undefined : navigate}
                        columns={!split || wrapOriginal ? columns[0] : undefined}
                        code={left && codeByLine.get(left)}
                        action={split ? undefined : hunkButton(hunkIndex)}
                        add={commentable}
                        {...(split ? undefined : guide(left))}
                      />
                      {split && <span className="patch-gutter">{hunkButton(hunkIndex)}</span>}
                      {split && (
                        <Cell
                          line={right}
                          tabSize={tabSize}
                          control={control}
                          side="right"
                          move={navigate}
                          columns={wrapModified ? columns[1] : undefined}
                          code={right && codeByLine.get(right)}
                          add={commentable}
                          {...guide(right)}
                        />
                      )}
                    </div>
                    {notesAt.get(i)?.map((note) => (
                      <div className="patch-note" key={note.id}>
                        {note.view}
                      </div>
                    ))}
                    {ends?.[1] === i && commentBox}
                  </Fragment>
                ),
              )}
              {rows.length > limit && (
                <button onClick={() => setLimit(limit + 2000)}>Show more lines</button>
              )}
            </pre>
          )}
        </>
      )}
    </article>
  );
}

export function ChangesDiff(props: Props) {
  const [pending, setPending] = useState(false);
  // Only a different comparison gets fresh resize history and navigation.
  // Keep any pending index action across switches.
  return (
    <Comparison
      key={JSON.stringify([props.review.scope, props.review.path])}
      {...props}
      {...{ pending, setPending }}
    />
  );
}

function Comparison({
  review,
  given,
  repo,
  revision,
  open,
  dirty,
  close,
  comment,
  onPositionChange,
  onMetadataChange,
  goToRef,
  preferences,
  save,
  pending,
  setPending,
}: Props & {
  pending: boolean;
  setPending: (pending: boolean) => void;
}) {
  const ws = useWorkspace();
  const preview = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (review.path) preview.current?.focus({ preventScroll: true });
  }, [review.path]);
  const list = useRef<HTMLDivElement>(null);
  const layout = useDiffLayout(list, preferences, save, review.buffer);
  const { split, wrapOriginal, wrapModified } = layout;
  const [draft, write] = useState<LineComment>();
  const { scope, path } = review;
  // FilePatch remounts after every stage. Stay on the raw patch meanwhile.
  const [raw, setRaw] = useState(false);
  const whitespace: Whitespace = {
    show: !preferences.hideWhitespace,
    raw,
    setRaw,
    setShow: (show) => save({ hideWhitespace: !show }),
  };
  // A refresh replaces FilePatch but retains the current scroll anchor.
  const position = useRef<ScrollPosition>(null);
  const [caret, setCaret] = useState<Caret>();
  const checkout = repo.checkout;
  const apply: NonNullable<HunkControl["apply"]> = async (path, patch, target, stageLine) => {
    if (pending || dirty(path) || !checkout || checkout.readOnly) return;
    setPending(true);
    try {
      const base = { path, revision: checkout.revision };
      const identify = (n: number) => hunkId(scope, patch.header, patch.hunks[n]);
      if (typeof target === "number") {
        await ws.call("gitAction", {
          ...base,
          kind: scope === "staged" ? "unstageHunk" : "stageHunk",
          hunk: target,
          hunkId: await identify(target),
        });
        if (stageLine)
          setCaret(
            (current) =>
              current && {
                ...current,
                line: Math.min(stageLine, current.text?.split("\n").length ?? stageLine),
                column: 1,
                preferred: undefined,
                display: undefined,
                anchor: undefined,
                selected: undefined,
                wrapEnd: undefined,
              },
          );
      } else {
        const hunks = await Promise.all(
          [...target.hunks]
            .sort(([a], [b]) => a - b)
            .map(async ([hunk, lines]) => ({
              hunk,
              hunkId: await identify(hunk),
              lines: [...lines].sort((a, b) => a - b),
            })),
        );
        const kind = scope === "staged" ? "unstageLines" : "stageLines";
        await ws.call(
          "gitAction",
          hunks.length === 1 ? { ...base, kind, ...hunks[0] } : { ...base, kind, hunks },
        );
      }
    } catch (error) {
      review.error(error);
    } finally {
      await review.refresh();
      setPending(false);
    }
  };
  const files = (given?.files ?? repo.checkout?.[scope])?.filter((f) => !path || f.path === path) ?? [];
  // FilePatch remounts on every refresh, so the folds live here.
  const all = useDiffFiles(
    list,
    files,
    (file) => !path && file !== review.file && preferences.diffFiles === "collapsed",
    preferences,
    save,
    review.file,
  );
  const shown = path ? files : all.shown;
  // FilePatch remounts on every refresh. Only the comparison owns the
  // footer override, so refreshing must not expose the source cursor.
  const line = files.length ? caret?.line : undefined;
  const column = caret?.display ?? caret?.column;
  const selected = caret?.selected;
  useLayoutEffect(() => {
    if (line && column) onPositionChange?.(selected ? { line, column, selected } : { line, column });
    else if (column) onPositionChange?.(null);
  }, [line, column, selected, onPositionChange]);
  useLayoutEffect(() => () => onPositionChange?.(null), [onPositionChange]);
  const title = given?.title ?? (scope === "staged" ? "Staged Changes" : "Working Tree");
  const toolbar = (
    <>
      {layout.tools}
      {!path && all.tools}
      <button data-tip aria-label="Close diff" onClick={close}>
        <X />
      </button>
    </>
  );
  return (
    <div
      ref={preview}
      tabIndex={-1}
      className="changes-preview"
      role="region"
      aria-label="Changes preview"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      {(!path || !files.length) && (
        <div className="row patch-title">
          <FileDiff />
          <strong className="clip fill" data-tip={title || undefined}>
            {title}
          </strong>
          {toolbar}
        </div>
      )}
      <div className="diff-body fill">
        <div className="diff-list">
          <div className="scroll fill" ref={list}>
            {!files.length && (
              <p className="muted">{given?.empty ?? "No remaining changes in this comparison."}</p>
            )}
            {!path && all.onlyTests}
            {shown.map((entry) => (
              <FilePatch
                key={
                  given ? entry.path : JSON.stringify([revision, repo.checkout?.revision, entry.path])
                }
                given={given?.patches.get(entry.path)}
                aside={given?.aside?.(entry.path)}
                {...{ entry, scope, split, wrapOriginal, wrapModified, open, dirty, pending }}
                collapsed={all.folded(entry.path)}
                collapse={(value) => all.fold(entry.path, value)}
                {...{ draft, write, comment }}
                position={path ? position : undefined}
                caret={caret}
                setCaret={path ? setCaret : undefined}
                goToRef={path ? goToRef : undefined}
                onMetadataChange={path ? onMetadataChange : undefined}
                toolbar={path ? toolbar : undefined}
                whitespace={whitespace}
                title={given?.source ?? (scope === "staged" ? "Index" : "Working Tree")}
                apply={given || checkout?.readOnly ? undefined : apply}
              />
            ))}
          </div>
        </div>
        {!path && all.tree}
      </div>
    </div>
  );
}
