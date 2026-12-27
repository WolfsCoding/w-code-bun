import { useEffect, useMemo, useRef, useState, type ComponentProps } from "react";
import { FoldVertical, History, RotateCcw, UnfoldVertical } from "@w-code/icons";
import type { StepPatches } from "@w-code/agents";
import type { GitEntry, TurnChange, TurnEvent, TurnSummary } from "@w-code/contracts";
import { textPatch } from "@w-code/workspace/textPatch";
import { clock, dateTime } from "../app/time";
import { useWorkspace } from "../app/workspace";
import { projectPath } from "../chat/reply/paths";
import { usePreferences } from "../settings/context";
import { ConfirmDialog, type Confirmation } from "../ui/dialogs";
import { Select } from "../ui/Select";
import { ChangesDiff } from "./Diff";
import "./turn.css";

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
    case "patches":
      return "Edit recorded";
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
const fileCount = (n: number) => n + (n === 1 ? " file" : " files");
const messageOf = (error: unknown) => (error instanceof Error ? error.message : String(error));
export const statusOf = ({ before, after }: TurnChange) =>
  before === null ? "A" : after === null ? "D" : "M";

/** The files of one edit, named as in the project when they are in it. */
export function editOf({ files }: StepPatches, root: string) {
  const entries = new Map<string, GitEntry>();
  const patches = new Map<string, string>();
  for (const { path: reported, status, patch } of files) {
    const inside = projectPath(reported, root);
    const path = inside ?? reported;
    entries.set(path, {
      path,
      status,
      // There is nothing to open.
      deleted: status === "D" || !inside || undefined,
      unavailable:
        patch === null
          ? "Not kept, because the edit is large or the file may hold credentials."
          : undefined,
    });
    // An agent can report several edits of a file in one call. Without its first line, the file
    // names of a second patch would read as changed lines.
    if (patch !== null) {
      const whole = patch.startsWith("diff ") ? patch : `diff --git a/${path} b/${path}\n` + patch;
      patches.set(path, [patches.get(path), whole].filter(Boolean).join("\n"));
    }
  }
  return { files: [...entries.values()], patches };
}

/** The recorded files of a turn in the normal diff, and the way to restore them. */
export function TurnDiff({
  thread,
  restored: refreshed,
  ...props
}: Omit<ComponentProps<typeof ChangesDiff>, "given"> & {
  thread: string;
  /** Files on disk changed. `removed` no longer exist. */
  restored: (removed: string[]) => void;
}) {
  const ws = useWorkspace();
  const { timeFormat } = usePreferences();
  const { review, revision, dirty, close } = props;
  const [turns, list] = useState<TurnSummary[]>();
  const [id, select] = useState(review.turn ?? "");
  const [files, changes] = useState<TurnChange[]>();
  const [steps, setSteps] = useState<StepPatches[]>();
  const [step, showStep] = useState(review.step ?? "");
  const [events, log] = useState<TurnEvent[]>([]);
  const [matched, setMatched] = useState<ReadonlySet<string>>(new Set());
  const [whole, setWhole] = useState<ReadonlySet<string>>(new Set());
  const [confirm, ask] = useState<Confirmation>();
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const pane = useRef<HTMLDivElement>(null);
  const previewRequest = useRef(0);
  const current = turns?.find((turn) => turn.id === id);
  const status = current?.status;
  // A rewound turn is no longer part of the conversation. Only Undo stays for its restored files.
  const rewound = status === "rolled_back";
  const remaining = files?.filter((file) => !file.restored) ?? [];
  const undoable = files?.filter((file) => file.restored) ?? [];
  const interrupted = remaining.some((file) => file.pendingRestore);
  const matches = (file: TurnChange) => !file.restored && !file.pendingRestore && matched.has(file.path);
  const batchLabel = undoable.length ? "Restore remaining files" : "Restore all files";
  const thoughts = events.filter(
    ({ event }) => event.type === "status" && event.value === "reasoning",
  ).length;
  useEffect(() => {
    if (!review.proactive) pane.current?.focus({ preventScroll: true });
  }, []);
  // The pane stays open while turns run, and each one ends with a new revision.
  useEffect(() => {
    let live = true;
    ws.call("turns", thread).then(
      (rows) => {
        if (!live) return;
        list(rows);
        select((old) => old || rows[0]?.id || "");
      },
      (e) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [ws, thread, revision]);
  useEffect(() => {
    if (!status) return;
    let live = true;
    ws.call("turnPatches", thread, id).then(
      (next) => live && setSteps(next),
      (e) => live && setError(messageOf(e)),
    );
    return () => {
      live = false;
    };
  }, [ws, thread, id, status, revision]);
  useEffect(() => {
    if (!status) return;
    let live = true;
    changes(undefined);
    log([]);
    setWhole(new Set());
    setNotice("");
    setError("");
    async function read() {
      const rows = await ws.call("turnChanges", thread, id);
      if (!live) return;
      changes(rows);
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
    read().catch((e) => live && setError(messageOf(e)));
    return () => {
      live = false;
      previewRequest.current++;
    };
  }, [ws, thread, id, status]);
  useEffect(() => {
    setMatched(new Set());
    if (!files?.some((file) => !file.restored)) return;
    let live = true;
    ws.call("previewCheckpoint", thread, id, null, "before").then(
      (writes) => {
        if (live) setMatched(new Set(files.map((f) => f.path).filter((path) => !writes.includes(path))));
      },
      () => {
        // A conflict or a running turn is reported when the user restores.
      },
    );
    return () => {
      live = false;
    };
  }, [ws, thread, id, files, revision]);
  const patches = useMemo(
    () => new Map(files?.map((file) => [file.path, textPatch(file.path, file.before, file.after)])),
    [files],
  );
  const entries = useMemo(() => {
    const key = (path?: string) => (ws.root.includes("\\") ? path?.toLowerCase() : path);
    const rest = (path: string) => Number(key(path) !== key(review.file));
    return (files ?? [])
      .map((file) => ({
        path: file.path,
        status: statusOf(file),
        deleted: file.after === null || undefined,
      }))
      .sort((a, b) => rest(a.path) - rest(b.path));
  }, [files, review.file, ws.root]);
  const shownPatches = useMemo(() => {
    const shown = new Map(patches);
    for (const { path, before, after } of files ?? [])
      if (whole.has(path)) shown.set(path, textPatch(path, before, after, Infinity));
    return shown;
  }, [patches, files, whole]);
  const position = steps?.findIndex((item) => item.step === step) ?? -1;
  const shownStep = steps?.[position];
  const edit = useMemo(() => shownStep && editOf(shownStep, ws.root), [shownStep, ws.root]);
  const editName = `Edit ${position + 1} of ${steps?.length}`;
  function forgetAttempt(path: string) {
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
  /** Restores or undoes one file, or all of them without one. */
  async function restore(undo: boolean, file?: TurnChange) {
    const selected = file ? [file] : undo ? undoable : remaining;
    const path = file?.path ?? null;
    const target = undo ? "after" : "before";
    const request = ++previewRequest.current;
    setError("");
    setNotice("");
    let writes: string[];
    try {
      writes = await ws.call("previewCheckpoint", thread, id, path, target);
    } catch (e) {
      if (request === previewRequest.current) setError(messageOf(e));
      return;
    }
    if (request !== previewRequest.current) return;
    const pending = new Set(writes);
    if (!undo) {
      const same = selected.map((f) => f.path).filter((name) => !pending.has(name));
      setMatched((old) => new Set([...[...old].filter((name) => !pending.has(name)), ...same]));
      if (!writes.length && !selected.some((f) => f.pendingRestore)) {
        setNotice(
          file
            ? file.path + " already matches its version before this turn."
            : "All remaining files already match their versions before this turn.",
        );
        return;
      }
    }
    const attempts = selected.filter((f) => f.pendingRestore).map((f) => f.path);
    if (selected.filter((f) => pending.has(f.path)).length !== writes.length) {
      setError("The restore history changed. Reopen Turn history to review it again.");
      return;
    }
    const removed = selected.filter((f) => pending.has(f.path) && f[target] === null).map((f) => f.path);
    const label = file
      ? undo
        ? "Undo restore"
        : "Restore file"
      : undo
        ? "Undo all restores"
        : batchLabel;
    const subject = file?.path ?? writes.length + " recorded file" + (writes.length === 1 ? "" : "s");
    const adoptions = attempts.filter((name) => !pending.has(name)).length;
    const title = adoptions
      ? writes.length
        ? `Restore ${fileCount(writes.length)} and add ${adoptions} more to Undo?`
        : `Add ${fileCount(adoptions)} to Undo without changing disk contents?`
      : writes.length
        ? (undo ? "Undo restore for " : "Restore ") + subject + "?"
        : "No file changes needed";
    const plan = selected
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
          ? " If you reverted a file yourself, cancel and choose Forget attempt next to it."
          : "") +
        "\n\n" +
        plan,
      confirmLabel: writes.length ? label : "Update history",
      destructive: writes.length > 0,
      onConfirm: async () => {
        const conflict = selected.find(
          (f) => (pending.has(f.path) || f.pendingRestore || undo) && dirty(f.path),
        );
        if (conflict) throw Error("Save or discard unsaved changes in " + conflict.path + " first.");
        await ws.call("restoreCheckpoint", thread, id, path, target, writes, attempts);
        changes(await ws.call("turnChanges", thread, id));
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
  function controls(path: string) {
    const file = files?.find((f) => f.path === path);
    if (!file) return;
    const full = whole.has(path);
    const already = matches(file);
    const state = file.restored
      ? ["Restored", "This file has its contents from before this turn again."]
      : file.pendingRestore
        ? [
            "Interrupted",
            "Restore was interrupted. If you reverted this file yourself, forget the attempt to keep it out of Undo.",
          ]
        : already && ["Already matches", "This file already matches its version before this turn."];
    return (
      <>
        {state && (
          <small className="turn-state" data-tip={state[1]}>
            {state[0]}
          </small>
        )}
        {file.before !== null && file.after !== null && (
          <button
            data-tip
            aria-label={full ? "Show changes only" : "Show all lines"}
            onClick={() =>
              setWhole((old) => new Set(full ? [...old].filter((x) => x !== path) : [...old, path]))
            }
          >
            {full ? <FoldVertical /> : <UnfoldVertical />}
          </button>
        )}
        {file.pendingRestore && <button onClick={() => forgetAttempt(path)}>Forget attempt</button>}
        {(!rewound || file.restored || file.pendingRestore) && (
          <button
            disabled={dirty(path)}
            data-tip={
              dirty(path)
                ? "Unsaved editor changes block restore."
                : file.before === null && !file.restored && !file.pendingRestore
                  ? "Created in this turn. Restoring removes this file from the workspace."
                  : undefined
            }
            onClick={() => void restore(!!file.restored, file)}
          >
            <RotateCcw />
            {file.restored
              ? "Undo restore"
              : file.pendingRestore
                ? "Resume restore"
                : already
                  ? "Check again"
                  : "Restore file"}
          </button>
        )}
      </>
    );
  }
  const open = remaining.filter((file) => !matches(file));
  const said =
    notice ||
    (step && steps && !edit
      ? "No diff was recorded for this edit. These are the files of the whole turn."
      : interrupted
        ? "An interrupted restore needs review. Resume or forget it at each file marked Interrupted."
        : rewound &&
          remaining.length > 0 &&
          "This turn was rewound with its files kept. Restore is no longer offered.");
  const source = "Turn “" + (current?.userText.slice(0, 80) ?? "") + "”";
  const empty = !turns
    ? "Loading…"
    : !turns.length
      ? "No recorded turns in this thread yet."
      : !current
        ? "This turn belongs to a different thread."
        : status === "running"
          ? "This turn is still running. Its files show here when it is done."
          : files
            ? "No recorded file changes."
            : "Loading…";
  return (
    <>
      {/* The pane hides everything after it in the editor. */}
      {confirm && <ConfirmDialog dialog={confirm} close={() => ask(undefined)} />}
      <div
        ref={pane}
        tabIndex={-1}
        className="changes-preview turn-diff"
        role="region"
        aria-label="Turn history"
        onKeyDown={(e) => {
          if (e.key === "Escape") close();
        }}
      >
        <div className="row turn-head">
          <History />
          {turns?.length ? (
            <Select
              label="Select turn"
              className="fill"
              value={id}
              onChange={(next) => {
                select(next);
                setSteps(undefined);
                showStep("");
              }}
              options={turns.map((turn) => [
                turn.id,
                dateTime(turn.started, timeFormat) +
                  " · " +
                  (turn.userText.slice(0, 80) || turn.provider) +
                  (turn.status === "rolled_back" ? " · rewound" : ""),
              ])}
            />
          ) : (
            <strong className="fill">Turn history</strong>
          )}
          {!!steps?.length && (
            <Select
              label="Edits to show"
              className="turn-edits"
              value={edit ? step : ""}
              onChange={showStep}
              options={[
                ["", "Whole turn"],
                ...steps.map(({ step, files: [first, ...more] }, i): [string, string] => [
                  step,
                  `${i + 1}. ${projectPath(first.path, ws.root) ?? first.path}` +
                    (more.length ? ` and ${more.length} more` : ""),
                ]),
              ]}
            />
          )}
          {!edit && files && files.length > 1 && !rewound && open.length > 0 && (
            <button
              disabled={remaining.some((file) => dirty(file.path))}
              onClick={() => void restore(false)}
            >
              {batchLabel}
            </button>
          )}
          {!edit && files && files.length > 1 && undoable.length > 0 && (
            <button
              disabled={undoable.some((file) => dirty(file.path))}
              onClick={() => void restore(true)}
            >
              Undo all restores
            </button>
          )}
        </div>
        {error && <p role="alert">{error}</p>}
        {said && !edit && <p role="status">{said}</p>}
        <ChangesDiff
          key={JSON.stringify([id, edit && step])}
          {...props}
          given={
            edit
              ? { title: editName, source: editName + " of " + source, ...edit, empty }
              : {
                  title: current
                    ? [current.provider, rewound ? "rewound" : status, current.coverage].join(" · ")
                    : "",
                  source,
                  files: entries,
                  patches: shownPatches,
                  empty,
                  aside: controls,
                }
          }
        />
        {events.length > 0 && (
          <details className="turn-activity">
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
        )}
      </div>
    </>
  );
}
