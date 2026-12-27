import { useContext, useEffect, useRef, useState, type ReactNode } from "react";
import type { ToolStep } from "@w-code/agents";
import { useWorkspace } from "../app/workspace";
import { FilePatch } from "../changes/Diff";
import { editOf } from "../changes/TurnDiff";
import { usePreferences } from "../settings/context";
import { ChangeCounts } from "./ChangeCounts";
import { TurnContext } from "./CommandOutput";
import { grown } from "./reply/grown";

function Diff({ step }: { step: string }) {
  const { root } = useWorkspace();
  const turn = useContext(TurnContext);
  const [diff, show] = useState<ReturnType<typeof editOf>>();
  const [note, say] = useState("Loading diff…");
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    if (!turn) return say("No diff was recorded.");
    let live = true;
    turn.patches().then(
      (steps) => {
        if (!live) return;
        const patch = steps.find((entry) => entry.step === step);
        show(patch && editOf(patch, root));
        say("No diff was recorded.");
      },
      () => live && say("The diff could not be loaded."),
    );
    return () => {
      live = false;
    };
  }, [turn, root, step]);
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

/** Keep the inline patch available while the turn runs or when there is no diff panel. */
export function DiffRow({
  step,
  changes,
  openDiff,
  children,
}: {
  step: string;
  changes: NonNullable<ToolStep["changes"]>;
  openDiff?: () => void;
  children: ReactNode;
}) {
  const { chatDiffs } = usePreferences();
  const [opened, setOpened] = useState(chatDiffs);
  return (
    <details
      className="chat-step"
      open={chatDiffs}
      onToggle={(event) => event.currentTarget.open && setOpened(true)}
    >
      <summary className="chat-activity">{children}</summary>
      <div className="chat-edit-actions">
        <ChangeCounts changes={changes} />
        {openDiff && <button onClick={openDiff}>Open diff</button>}
      </div>
      {opened && (chatDiffs || !openDiff) && <Diff step={step} />}
    </details>
  );
}
