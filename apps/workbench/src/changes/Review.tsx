import { alignChanges, lineChanges } from "./lineChanges";
import { useMemo, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, X } from "@w-code/icons";
import { Modal, ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { useWorkspace } from "../app/workspace";
import "./review.css";

function Comparison({
  left,
  right,
  labels = ["Before", "After"],
}: {
  left: string | null;
  right: string | null;
  labels?: string[];
}) {
  const changes = useMemo(() => lineChanges(left, right), [left, right]);
  const [expanded, expand] = useState(() => new Set<number>());
  const blocks = useMemo(() => changes && alignChanges(changes, expanded), [changes, expanded]);
  const panes = useRef<(HTMLPreElement | null)[]>([]);
  const [selected, select] = useState<number>();
  const edits = blocks?.filter((block) => block.changed) ?? [];
  function navigate(delta: number) {
    const index = ((selected ?? (delta > 0 ? -1 : 0)) + delta + edits.length) % edits.length;
    select(index);
    for (const pane of panes.current) {
      if (!pane) continue;
      const target = pane.querySelectorAll<HTMLElement>("[data-change]")[index];
      pane.scrollTop += target.getBoundingClientRect().top - pane.getBoundingClientRect().top - 68;
    }
  }
  useLayoutEffect(() => {
    if (!blocks) return;
    const columns = panes.current.filter((pane): pane is HTMLPreElement => !!pane);
    // Both panes need the same horizontal range even if only one has a long line.
    const measure = () => {
      const scrolled = Math.max(...columns.map((pane) => pane.scrollLeft));
      for (const pane of columns) pane.style.removeProperty("--review-width");
      if (!columns.some((pane) => pane.scrollWidth > pane.clientWidth)) return;
      const width = Math.max(...columns.map((pane) => pane.scrollWidth));
      for (const pane of columns) {
        pane.style.setProperty("--review-width", width + "px");
        // Measuring without the shared width pulled the narrower pane back to the start.
        pane.scrollLeft = scrolled;
      }
    };
    const observer = new ResizeObserver(measure);
    for (const pane of columns) observer.observe(pane);
    measure();
    return () => observer.disconnect();
  }, [blocks]);
  return (
    <>
      {!blocks && <p>Large change. Showing both versions without line highlights.</p>}
      <div className="review-comparison">
        {[left, right].map((text, i) => (
          <div key={i}>
            <strong>
              {labels[i]}
              {text === null && <i> · File absent</i>}
              {i === 1 && edits.length > 1 && (
                <span className="review-navigation">
                  <span aria-live="polite">
                    {selected === undefined
                      ? edits.length + " changes"
                      : selected + 1 + " of " + edits.length}
                  </span>
                  <button data-tip aria-label="Previous change" onClick={() => navigate(-1)}>
                    <ChevronUp />
                  </button>
                  <button data-tip aria-label="Next change" onClick={() => navigate(1)}>
                    <ChevronDown />
                  </button>
                </span>
              )}
            </strong>
            <pre
              tabIndex={0}
              aria-label={labels[i]}
              ref={(node) => {
                panes.current[i] = node;
              }}
              onScroll={(event) => {
                const other = panes.current[1 - i];
                if (!blocks || !other) return;
                const { scrollTop, scrollLeft } = event.currentTarget;
                if (other.scrollTop !== scrollTop) other.scrollTop = scrollTop;
                if (other.scrollLeft !== scrollLeft) other.scrollLeft = scrollLeft;
              }}
            >
              {blocks
                ? blocks.map((block, index) => {
                    if (block.hidden)
                      return (
                        <button
                          className="review-expand"
                          key={index}
                          onClick={() => expand((prev) => new Set(prev).add(block.sides[0].start))}
                        >
                          Show {block.hidden} unchanged lines
                        </button>
                      );
                    const { text, count, start } = block.sides[i];
                    const value = text.replace(/\r?\n$/, "");
                    return (
                      <span
                        key={index}
                        className="review-block"
                        data-change={block.changed || undefined}
                        aria-current={(selected !== undefined && edits[selected] === block) || undefined}
                        style={{ height: block.height * 20 }}
                      >
                        <span className="review-lines" aria-hidden="true">
                          {Array.from({ length: count }, (_, n) => start + n).join("\n")}
                        </span>
                        {block.changed && count ? (
                          <mark style={{ height: count * 20 }}>{value}</mark>
                        ) : (
                          <span>{value}</span>
                        )}
                        {block.height > count && (
                          <span
                            aria-hidden="true"
                            className="review-filler"
                            style={{ height: (block.height - count) * 20 }}
                          />
                        )}
                      </span>
                    );
                  })
                : text}
            </pre>
          </div>
        ))}
      </div>
    </>
  );
}

type Common = { close: () => void };
type Disk = { text: string; version: string };
export type Conflict = { path: string; disk: Disk; local: string; group?: string };
export function SaveConflict({
  conflict,
  done,
  close,
}: Common & { conflict: Conflict; done: (value: Disk) => void }) {
  const ws = useWorkspace();
  const { path, local } = conflict;
  const [disk, setDisk] = useState(conflict.disk);
  const [confirm, ask] = useState<Confirmation>();
  const [notice, setNotice] = useState("");
  function resolve(overwrite: boolean) {
    ask({
      title: overwrite ? "Overwrite " + path + "?" : "Discard local edits?",
      description: overwrite
        ? "Replace the reviewed disk version with your editor text."
        : "Replace your editor text with the reviewed disk version.",
      destructive: true,
      confirmLabel: overwrite ? "Overwrite" : "Discard edits",
      onConfirm: async () => {
        const current = await ws.call("read", path);
        if (current.version !== disk.version) {
          setDisk(current);
          setNotice("The file changed again. Review the latest version before continuing.");
          return;
        }
        done(
          overwrite ? { text: local, ...(await ws.call("save", path, local, disk.version)) } : current,
        );
      },
    });
  }
  return (
    <Modal label="Save conflict" close={close} className="turn-review">
      <div className="row review-heading">
        <strong className="fill">Save conflict · {path}</strong>
        <button data-tip aria-label="Close comparison" onClick={close}>
          <X />
        </button>
      </div>
      <p role="status">{notice || "This file changed on disk. Review both versions before saving."}</p>
      <Comparison key={disk.version} left={disk.text} right={local} labels={["On disk", "Your edits"]} />
      <div className="row review-actions">
        <button onClick={() => resolve(false)}>Use disk version</button>
        <button onClick={() => resolve(true)}>Overwrite disk version</button>
        <button className="primary" data-initial-focus onClick={close}>
          Keep editing
        </button>
      </div>
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </Modal>
  );
}
