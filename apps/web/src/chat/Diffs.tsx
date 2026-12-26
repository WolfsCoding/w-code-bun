import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import { textPatch } from "@w-code/workspace/textPatch";
import { useWorkspace, type Workspace } from "../app/workspace";
import { FilePatch } from "../changes/Diff";
import { editOf, statusOf } from "../changes/TurnDiff";
import { usePreferences } from "../settings/context";
import { TurnContext, type RecordedTurn } from "./CommandOutput";
import { grown } from "./reply/grown";
import { projectPath } from "./reply/paths";

/** One tool call, or everything the turn did to one file. */
type Of = { step: string } | { path: string };

async function read(turn: RecordedTurn, of: Of, { root }: Workspace) {
  const steps = await turn.patches();
  if ("step" in of) {
    const step = steps.find(({ step }) => step === of.step);
    return step && editOf(step, root);
  }
  const key = (path: string) => {
    const name = projectPath(path, root) ?? path;
    return root.includes("\\") ? name.toLowerCase() : name;
  };
  const same = ({ path }: { path: string }) => key(path) === key(of.path);
  const change = (await turn.changes()).find(same);
  // Outside a Git repository only the single edits are recorded.
  if (!change)
    return editOf({ step: "", files: steps.flatMap(({ files }) => files.filter(same)) }, root);
  const { path, before, after } = change;
  return {
    files: [{ path, status: statusOf(change) }],
    patches: new Map([[path, textPatch(path, before, after)]]),
  };
}

function Diff({ of }: { of: Of }) {
  const ws = useWorkspace();
  const turn = useContext(TurnContext);
  const [diff, show] = useState<ReturnType<typeof editOf>>();
  const [note, say] = useState("Loading diff…");
  const box = useRef<HTMLDivElement>(null);
  const key = JSON.stringify(of);
  useEffect(() => {
    if (!turn) return say("No diff was recorded.");
    let live = true;
    read(turn, of, ws).then(
      (next) => {
        if (!live) return;
        show(next);
        say("No diff was recorded.");
      },
      () => live && say("The diff could not be loaded."),
    );
    return () => {
      live = false;
    };
  }, [turn, ws, key]);
  useEffect(() => {
    const observer = new ResizeObserver(() => grown(box.current!));
    observer.observe(box.current!);
    return () => observer.disconnect();
  }, []);
  return (
    <div className="chat-diff" ref={box}>
      {diff?.files.length ? (
        diff.files.map((entry) => (
          <div key={entry.path}>
            {diff.files.length > 1 && <small className="chat-diff-name">{entry.path}</small>}
            <FilePatch
              bare
              wrapOriginal
              wrapModified
              split={false}
              entry={entry}
              given={diff.patches.get(entry.path)}
            />
          </div>
        ))
      ) : (
        <p>{note}</p>
      )}
    </div>
  );
}

/** A row about an edit that opens to its diff, as all of them do when the user wants diffs shown. */
export function DiffRow({
  of,
  className,
  rowClass,
  action,
  children,
}: {
  of: Of;
  className: string;
  rowClass?: string;
  /** A button next to the open diff. */
  action?: { label: string; icon: ReactNode; run: () => void };
  children: ReactNode;
}) {
  const { chatDiffs } = usePreferences();
  const [opened, setOpened] = useState(chatDiffs);
  return (
    <details
      className={className}
      open={chatDiffs}
      onToggle={(event) => event.currentTarget.open && setOpened(true)}
    >
      <summary className={rowClass}>{children}</summary>
      {action && (
        <button
          type="button"
          className="chat-row-action"
          data-tip
          aria-label={action.label}
          onClick={action.run}
        >
          {action.icon}
        </button>
      )}
      {opened && <Diff of={of} />}
    </details>
  );
}
