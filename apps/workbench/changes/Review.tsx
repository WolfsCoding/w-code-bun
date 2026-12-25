import { alignChanges, lineChanges } from "./lineChanges";
import { useMemo, useEffect, useLayoutEffect, useRef, useState } from "react";
import { ChevronDown, ChevronUp, History, RotateCcw, X } from "lucide-react";
import type { TurnSummary, TurnChange, TurnEvent } from "../../../packages/protocol";
import { Modal, ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { useWorkspace } from "../app/workspace";
import { usePreferences } from "../settings/context";
import { clock, dateTime } from "../app/time";
import { Select } from "../ui/Select";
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

function eventLabel({ event }: TurnEvent) {
  switch (event.type) {
    case "status":
      return event.value === "reasoning" ? "Thought" : event.value;
    case "tool":
      return event.value.name + " · " + event.value.status;
    case "usage":
      return event.value.input + " input · " + event.value.output + " output tokens";
    case "input":
    case "approval":
      return event.type + " · " + event.value.name;
    case "session":
      return "Session connected";
    case "resolved":
      return "Request resolved";
    case "context":
      return "Context · " + event.value.used + " tokens";
    case "goal":
      return "Goal · " + (event.value?.status ?? "cleared");
    case "tasks": {
      const done = event.value.filter((task) => task.status === "completed").length;
      return `Tasks · ${done}/${event.value.length}`;
    }
    case "limit":
      return "Usage limit reached";
    case "subagent":
      return "Subagent " + (event.value.name ?? "") + " · " + event.value.status;
    case "end":
      return "Completed";
    default:
      return event.value;
  }
}

export function TurnReview({
  thread,
  selected,
  path: wanted,
  close,
  dirty,
  refreshed,
}: Common & {
  thread: string;
  selected: string;
  /** The file to show first. */
  path?: string;
  dirty: (path: string) => boolean;
  refreshed: (removed: string[]) => void;
}) {
  const ws = useWorkspace();
  const { timeFormat } = usePreferences();
  const [turns, list] = useState<TurnSummary[]>();
  const [id, select] = useState(selected);
  const [files, changes] = useState<TurnChange[]>();
  const [events, log] = useState<TurnEvent[]>([]);
  const [matched, setMatched] = useState<TurnChange>();
  const [path, pick] = useState("");
  const [confirm, ask] = useState<Confirmation>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const current = turns?.find((t) => t.id === id);
  const file = files?.find((f) => f.path === path);
  const remaining = files?.filter((f) => !f.restored) ?? [];
  const interrupted = remaining.filter((f) => f.pendingRestore);
  const restored = files?.filter((f) => f.restored) ?? [];
  const batchLabel = restored.length ? "Restore remaining files" : "Restore all files";
  const alreadyMatches = !!file && matched === file;
  // A rewound turn is no longer part of the conversation. Only Undo stays for its restored files.
  const rewound = current?.status === "rolled_back";
  const canRestoreBatch =
    !rewound && (remaining.length > 1 || (remaining.length === 1 && !alreadyMatches));
  const thoughts = events.filter(
    ({ event }) => event.type === "status" && event.value === "reasoning",
  ).length;
  useEffect(() => {
    let live = true;
    ws.call("turns", thread)
      .then((rows) => {
        if (live) {
          list(rows);
          select(selected || rows[0]?.id || "");
        }
      })
      .catch((e) => setError(e.message));
    return () => {
      live = false;
    };
  }, [thread, selected]);
  useEffect(() => {
    if (!id) return;
    let live = true;
    changes(undefined);
    log([]);
    setNotice("");
    setError("");
    async function read() {
      const rows = await ws.call("turnChanges", thread, id);
      if (!live) return;
      changes(rows);
      const same = (path: string) => (ws.root.includes("\\") ? path.toLowerCase() : path);
      const first = wanted && rows.find((row) => same(row.path) === same(wanted));
      pick((first || rows[0])?.path ?? "");
      let cursor = 0;
      const activity: TurnEvent[] = [];
      while (live) {
        const page = await ws.call("turnEvents", thread, id, cursor);
        for (const row of page) {
          cursor = row.sequence;
          if (row.event.type !== "text") activity.push(row);
        }
        if (page.length < 500) break;
      }
      if (live) log(activity);
    }
    read().catch((e) => {
      if (live) setError(e.message);
    });
    return () => {
      live = false;
    };
  }, [id, thread]);
  const previewRequest = useRef(0);
  // Inspect only the selected path. An unfinished restore still needs the
  // history update even when the file is already at its intended version.
  useEffect(() => {
    setMatched(undefined);
    if (!file || file.restored || file.pendingRestore) return;
    let active = true;
    ws.call("previewCheckpoint", thread, id, file.path, "before")
      .then((writes) => {
        if (active && !writes.length) setMatched(file);
      })
      .catch(() => {
        // A conflict or active turn is reported on explicit preview.
      });
    return () => {
      active = false;
    };
  }, [thread, id, file]);
  useEffect(
    () => () => {
      previewRequest.current++;
    },
    [thread, id, path],
  );
  function forgetAttempt() {
    ask({
      title: "Forget interrupted restore?",
      description: "Keep " + path + " as it is. This attempt will no longer be eligible for Undo.",
      confirmLabel: "Forget attempt",
      initialFocus: "cancel",
      onConfirm: async () => {
        await ws.call("forgetPendingRestore", thread, id, path);
        changes(await ws.call("turnChanges", thread, id));
        setError("");
        setNotice("Forgot the interrupted restore. No files changed.");
      },
    });
  }
  async function restore(all: boolean, undo: boolean) {
    if (!files || !file) return;
    const selected = all ? (undo ? restored : remaining) : [file];
    const target = undo ? "after" : "before";
    const request = ++previewRequest.current;
    if (!all) setMatched(undefined);
    setError("");
    setNotice("");
    let writes: string[];
    try {
      writes = await ws.call("previewCheckpoint", thread, id, all ? null : path, target);
    } catch (e) {
      if (request === previewRequest.current) setError(e instanceof Error ? e.message : String(e));
      return;
    }
    if (request !== previewRequest.current) return;
    if (!undo && !writes.length && !selected.some((f) => f.pendingRestore)) {
      if (!file.restored) setMatched(file);
      if (all) setNotice("All remaining files already match their versions before this turn.");
      return;
    }
    const pending = new Set(writes);
    const attempts = selected.filter((f) => f.pendingRestore).map((f) => f.path);
    if (selected.filter((f) => pending.has(f.path)).length !== writes.length) {
      setError("The restore history changed. Reopen Turn history to review it again.");
      return;
    }
    const removed = selected.filter((f) => pending.has(f.path) && f[target] === null).map((f) => f.path);
    const label = undo
      ? all
        ? "Undo all restores"
        : "Undo restore"
      : all
        ? batchLabel
        : "Restore file";
    const subject = all ? writes.length + " recorded file" + (writes.length === 1 ? "" : "s") : path;
    const adoptions = attempts.filter((name) => !pending.has(name)).length;
    const fileCount = (n: number) => n + (n === 1 ? " file" : " files");
    const title = adoptions
      ? writes.length
        ? `Restore ${fileCount(writes.length)} and add ${adoptions} more to Undo?`
        : `Add ${fileCount(adoptions)} to Undo without changing disk contents?`
      : writes.length
        ? (undo ? "Undo restore for " : "Restore ") + subject + "?"
        : "No file changes needed";
    const list = selected
      .map((f) => {
        if (!pending.has(f.path)) {
          if (f.pendingRestore)
            return "Already matches, include in Undo " + f.path + " (Forget attempt to exclude)";
          return (undo ? "Already matches, clear Undo for " : "Already matches, skip ") + f.path;
        }
        if (f[target] === null) return "Remove " + f.path;
        return (f[undo ? "before" : "after"] === null ? "Create " : "Replace ") + f.path;
      })
      .join("\n");
    ask({
      title,
      description:
        (writes.length
          ? "Return file contents to the state " + target + " this turn. Later edits block this action. "
          : "") +
        "Conversation history stays unchanged." +
        (adoptions
          ? " If you reverted a file yourself, cancel, select it and choose Forget attempt."
          : "") +
        "\n\n" +
        list,
      confirmLabel: writes.length ? label : "Update history",
      destructive: writes.length > 0,
      onConfirm: async () => {
        const conflict = selected.find(
          (f) => (pending.has(f.path) || f.pendingRestore || undo) && dirty(f.path),
        );
        if (conflict) throw Error("Save or discard unsaved changes in " + conflict.path + " first.");
        await ws.call("restoreCheckpoint", thread, id, all ? null : path, target, writes, attempts);
        const rows = await ws.call("turnChanges", thread, id);
        changes(rows);
        const result = writes.length
          ? (undo ? "Undid restore for " : "Restored ") + subject
          : "No files changed.";
        setNotice(
          adoptions
            ? result + (writes.length ? ". " : " ") + fileCount(adoptions) + " added to Undo."
            : result,
        );
        refreshed(removed);
      },
    });
  }
  return (
    <Modal label="Turn history" className="turn-review" close={close}>
      <div className="row review-heading">
        <History />
        <strong>Turn history</strong>
        {!!turns?.length && (
          <Select
            label="Select turn"
            className="fill"
            value={id}
            onChange={select}
            options={turns.map((t) => [
              t.id,
              dateTime(t.started, timeFormat) +
                " · " +
                (t.userText.slice(0, 80) || t.provider) +
                (t.status === "rolled_back" ? " · rewound" : ""),
            ])}
          />
        )}
        <button data-tip aria-label="Close history" onClick={close}>
          <X />
        </button>
      </div>
      {error && <p role="alert">{error}</p>}
      {turns?.length === 0 && <p>No recorded turns in this thread yet.</p>}
      {turns?.length && !current ? <p>This turn belongs to a different thread.</p> : null}
      {current && (
        <>
          <p>
            {current.provider} · {rewound ? "rewound" : current.status} · {current.coverage}
          </p>
          {files?.length === 0 && <p>No recorded file changes.</p>}
          {file && (
            <>
              <div className="row review-actions">
                <Select
                  className="fill"
                  label="Changed file"
                  value={path}
                  onChange={(path) => {
                    pick(path);
                    setNotice("");
                  }}
                  options={files!.map((f) => [
                    f.path,
                    f.path + (f.pendingRestore ? " (interrupted restore)" : ""),
                  ])}
                />
                {(!rewound || file.restored || file.pendingRestore) && (
                  <button disabled={dirty(path)} onClick={() => restore(false, !!file.restored)}>
                    <RotateCcw />
                    {file.restored
                      ? "Undo restore"
                      : file.pendingRestore
                        ? "Resume restore"
                        : alreadyMatches
                          ? "Check again"
                          : "Restore file"}
                  </button>
                )}
                {files && files.length > 1 && canRestoreBatch && (
                  <button
                    disabled={remaining.some((f) => dirty(f.path))}
                    onClick={() => restore(true, false)}
                  >
                    {batchLabel}
                  </button>
                )}
                {files && files.length > 1 && restored.length > 0 && (
                  <button
                    disabled={restored.some((f) => dirty(f.path))}
                    onClick={() => restore(true, true)}
                  >
                    Undo all restores
                  </button>
                )}
              </div>
              {interrupted.length > 0 && (
                <div className="row review-actions" role="status">
                  <span className="fill">
                    {file.pendingRestore
                      ? "Restore was interrupted. If you reverted this file yourself, forget the attempt to keep it out of Undo."
                      : "An interrupted restore needs review. Select a marked file to resume or forget it."}
                  </span>
                  {file.pendingRestore && <button onClick={forgetAttempt}>Forget attempt</button>}
                </div>
              )}
              {(dirty(path) ||
                alreadyMatches ||
                (rewound && !file.restored && !file.pendingRestore) ||
                (file.before === null && !file.restored && !file.pendingRestore) ||
                notice) && (
                <p role="status">
                  {notice ||
                    (rewound && !file.restored && !file.pendingRestore
                      ? "This turn was rewound with its files kept. Restore is no longer offered."
                      : dirty(path)
                        ? "Unsaved editor changes block restore."
                        : alreadyMatches
                          ? "This file already matches its version before this turn."
                          : "Created in this turn. Restoring removes this file from the workspace.")}
                </p>
              )}
              <Comparison key={path} left={file.before} right={file.after} />
            </>
          )}
          <details open={!file}>
            <summary>
              Activity · {events.length}
              {thoughts > 0 && (thoughts === 1 ? " · Thought" : " · Thought (×" + thoughts + ")")}
            </summary>
            {events.map((row) => (
              <div key={row.sequence}>
                <time>{clock(row.time, timeFormat, { timeStyle: "medium" })}</time> {eventLabel(row)}
              </div>
            ))}
          </details>
        </>
      )}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
    </Modal>
  );
}
