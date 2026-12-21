import { useEffect, useMemo, useRef, useState } from "react";
import { ChevronDown, ChevronRight, Columns2, FileDiff, FileSymlink, Rows2, X } from "lucide-react";
import type { GitEntry, GitScope, Repo } from "../../packages/protocol";
import { call } from "./api";
import { parsePatch, type Line } from "./changes-patch";

export type Review = { scope: GitScope; path?: string };
type Props = {
  review: Review;
  repo: Repo;
  revision: number;
  open: (path: string, line?: number) => void;
  dirty: (path: string) => boolean;
  close: () => void;
};

function Cell({ line, side }: { line?: Line; side?: "left" | "right" }) {
  if (!line) return <div className="patch-empty" />;
  return (
    <div className="patch-line" data-sign={line.sign}>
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
}: Pick<Props, "open" | "dirty"> & { entry: GitEntry; scope: GitScope; split: boolean }) {
  const [collapsed, collapse] = useState(false);
  const [patch, setPatch] = useState("");
  const [message, setMessage] = useState(entry.unavailable || "Loading changes…");
  const [limit, setLimit] = useState(2000);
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
      </div>
      {!collapsed && (
        <>
          {dirty(path) && <p className="muted">Unsaved editor changes are excluded.</p>}
          {!rows.length ? (
            <p className="muted">{metadata.join(" · ") || message}</p>
          ) : (
            <pre className={"patch-code" + (split ? " split" : "")}>
              {rows.slice(0, limit).map(({ left, right, hunk }, i) =>
                hunk ? (
                  <div className="patch-hunk" key={i}>
                    {hunk}
                  </div>
                ) : (
                  <div className="patch-row" key={i}>
                    <Cell line={left} side={split ? "left" : undefined} />
                    {split && <Cell line={right} side="right" />}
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
  const { scope, path } = review;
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
            {...{ entry, scope, split, open, dirty }}
          />
        ))}
      </div>
    </div>
  );
}
