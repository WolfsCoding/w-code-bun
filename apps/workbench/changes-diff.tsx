import { useEffect, useMemo, useRef, useState } from "react";
import {
  ChevronDown,
  ChevronRight,
  Columns2,
  FileDiff,
  FileSymlink,
  Minus,
  Plus,
  Rows2,
  X,
} from "lucide-react";
import type { GitEntry, GitScope, Repo } from "../../packages/protocol";
import { hunkId, textHunks } from "../../packages/workspace/git-hunks";
import { call } from "./api";
import { parsePatch, rangeChanges, type ChangePosition, type Line } from "./changes-patch";

export type Review = {
  scope: GitScope;
  path?: string;
  refresh: () => Promise<void>;
  error: (error: unknown) => void;
};
type HunkControl = {
  pending: boolean;
  apply?: (path: string, header: string, body: string, index: number, lines?: number[]) => void;
};
type Selection = { hunk: number; anchor: number; lines: Set<number> };
type LineControl = {
  selection?: Selection;
  disabled: boolean;
  toggle: (change: ChangePosition, shift: boolean) => void;
};
type Props = {
  review: Review;
  repo: Repo;
  revision: number;
  open: (path: string, line?: number) => void;
  dirty: (path: string) => boolean;
  close: () => void;
};

function Cell({ line, side, control }: { line?: Line; side?: "left" | "right"; control?: LineControl }) {
  if (!line) return <div className="patch-empty" />;
  const { change } = line;
  const selected =
    change && control?.selection?.hunk === change.hunk && control.selection.lines.has(change.index);
  const label = line.sign === "+" ? "Select added line " + line.next : "Select removed line " + line.old;
  return (
    <div className="patch-line" data-sign={line.sign} data-selected={selected}>
      {control && (
        <span className="patch-select">
          {change && (
            <input
              type="checkbox"
              aria-label={label}
              title={label + " · Shift-click to select a range in this hunk"}
              checked={!!selected}
              disabled={control.disabled}
              onChange={(event) => control.toggle(change, (event.nativeEvent as MouseEvent).shiftKey)}
            />
          )}
        </span>
      )}
      {side !== "right" && <span data-number={line.old} />}
      {side !== "left" && <span data-number={line.next} />}
      <span className="patch-sign" data-number={line.sign} />
      <span>{line.text || " "}</span>
    </div>
  );
}

function FilePatch({
  entry,
  scope,
  split,
  open,
  dirty,
  pending,
  apply,
}: Pick<Props, "open" | "dirty"> & HunkControl & { entry: GitEntry; scope: GitScope; split: boolean }) {
  const [collapsed, collapse] = useState(false);
  const [patch, setPatch] = useState("");
  const [message, setMessage] = useState(entry.unavailable || "Loading changes…");
  const [limit, setLimit] = useState(2000);
  const [selection, select] = useState<Selection>();
  const root = useRef<HTMLElement>(null);
  const { path, from, unavailable, deleted } = entry;
  useEffect(() => {
    if (unavailable) return;
    let active = true;
    const observer = new IntersectionObserver(
      ([event]) => {
        if (!event.isIntersecting || !active) return;
        observer.disconnect();
        call("diff", path, scope, from)
          .then((data) => {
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
    };
  }, [path, scope, from, unavailable]);
  const { rows, added, removed, metadata } = useMemo(() => parsePatch(patch, split), [patch, split]);
  const parts = useMemo(() => textHunks(entry, patch), [entry, patch]);
  const staged = scope === "staged";
  const action = staged ? "Unstage Hunk" : "Stage Hunk";
  const disabled = pending || dirty(path);
  function toggle({ hunk, index }: ChangePosition, shift: boolean) {
    if (disabled) return;
    const previous = selection?.hunk === hunk ? selection : undefined;
    const lines = new Set(previous?.lines);
    if (previous && shift) {
      for (const n of rangeChanges(rows, hunk, previous.anchor, index)) lines.add(n);
    } else if (lines.has(index)) lines.delete(index);
    else lines.add(index);
    select(lines.size ? { hunk, anchor: index, lines } : undefined);
  }
  const control = apply && parts ? { selection, disabled, toggle } : undefined;
  const first = rows.find((row) => row.left?.sign === "+" || row.right?.sign === "+");
  return (
    <article ref={root} className="patch-file">
      <div className="row patch-file-title">
        <button className="fill" aria-expanded={!collapsed} onClick={() => collapse(!collapsed)}>
          {collapsed ? <ChevronRight /> : <ChevronDown />}
          <span className="clip" title={path}>
            {from && from + " → "}
            {path}
          </span>
          {rows.length > 0 && (
            <>
              <span className="patch-added">+{added}</span>
              <span className="patch-removed">−{removed}</span>
            </>
          )}
        </button>
        {!deleted && !unavailable && (
          <button title="Open File" onClick={() => open(path, first?.right?.next ?? first?.left?.next)}>
            <FileSymlink />
          </button>
        )}
        {apply && parts && selection && !collapsed && (
          <div className="patch-selection row">
            <span aria-live="polite">{selection.lines.size} selected</span>
            <button
              disabled={disabled}
              onClick={() =>
                apply(
                  path,
                  parts.header,
                  parts.hunks[selection.hunk],
                  selection.hunk,
                  [...selection.lines].sort((a, b) => a - b),
                )
              }
            >
              {staged ? <Minus /> : <Plus />}
              {staged ? "Unstage Selected Lines" : "Stage Selected Lines"}
            </button>
            <button title="Clear selection" disabled={pending} onClick={() => select(undefined)}>
              <X />
            </button>
          </div>
        )}
      </div>
      {!collapsed && (
        <>
          {dirty(path) && <p className="muted">Unsaved editor changes are excluded.</p>}
          {!rows.length ? (
            <p className="muted">{metadata.join(" · ") || message}</p>
          ) : (
            <pre className={"patch-code" + (split ? " split" : "") + (control ? " selectable" : "")}>
              {rows.slice(0, limit).map(({ left, right, hunk, hunkIndex }, i) =>
                hunk ? (
                  <div className="patch-hunk row" key={i}>
                    <span className="fill">{hunk}</span>
                    {apply && parts && hunkIndex !== undefined && parts.hunks[hunkIndex] && (
                      <button
                        disabled={disabled || !!selection}
                        title={
                          dirty(path)
                            ? "Save edits before changing this hunk."
                            : selection
                              ? "Clear the selection to change a whole hunk."
                              : action
                        }
                        onClick={() => apply(path, parts.header, parts.hunks[hunkIndex], hunkIndex)}
                      >
                        {staged ? <Minus /> : <Plus />}
                        {action}
                      </button>
                    )}
                  </div>
                ) : (
                  <div className="patch-row" key={i}>
                    <Cell line={left} control={control} side={split ? "left" : undefined} />
                    {split && <Cell line={right} control={control} side="right" />}
                  </div>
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

export function ChangesDiff({ review, repo, revision, open, dirty, close }: Props) {
  const [split, setSplit] = useState(false);
  const [pending, setPending] = useState(false);
  const { scope, path } = review;
  const checkout = repo.checkout;
  async function apply(path: string, header: string, body: string, hunk: number, lines?: number[]) {
    if (pending || dirty(path) || !checkout || checkout.readOnly) return;
    setPending(true);
    try {
      const target = {
        path,
        hunk,
        revision: checkout.revision,
        hunkId: await hunkId(scope, header, body),
      };
      await call(
        "gitAction",
        lines
          ? { ...target, kind: scope === "staged" ? "unstageLines" : "stageLines", lines }
          : { ...target, kind: scope === "staged" ? "unstageHunk" : "stageHunk" },
      );
    } catch (error) {
      review.error(error);
    } finally {
      await review.refresh();
      setPending(false);
    }
  }
  const files = repo.checkout?.[scope].filter((f) => !path || f.path === path) ?? [];
  const title = scope === "staged" ? "Staged Changes" : "Working Tree";
  return (
    <div
      className="changes-preview"
      role="region"
      aria-label="Changes preview"
      onKeyDown={(e) => {
        if (e.key === "Escape") close();
      }}
    >
      <div className="row patch-title">
        <FileDiff />
        <strong className="clip fill">{title}</strong>
        <button aria-pressed={!split} title="Stacked diff view" onClick={() => setSplit(false)}>
          <Rows2 />
        </button>
        <button aria-pressed={split} title="Split diff view" onClick={() => setSplit(true)}>
          <Columns2 />
        </button>
        <button title="Close diff" onClick={close}>
          <X />
        </button>
      </div>
      <div className="scroll fill" key={JSON.stringify(review)}>
        {!files.length && <p className="muted">No remaining changes in this comparison.</p>}
        {files.map((entry) => (
          <FilePatch
            key={JSON.stringify([revision, repo.checkout?.revision, entry.path])}
            {...{ entry, scope, split, open, dirty, pending }}
            apply={checkout?.readOnly ? undefined : apply}
          />
        ))}
      </div>
    </div>
  );
}
