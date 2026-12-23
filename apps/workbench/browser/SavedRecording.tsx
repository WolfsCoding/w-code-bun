import { useState } from "react";
import { Check, Copy, FolderOpen, Video, X } from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { recordingPrompt, type Recording } from "../../../packages/browser/types";
import { browser } from "./client";

export function SavedRecording({
  thread,
  recording,
  desktop,
  attach,
}: {
  thread: string;
  recording: Recording;
  desktop: boolean;
  attach: (thread: string, attachment: Attachment) => void;
}) {
  // The path that was copied, so a newer recording starts without the note.
  const [copied, copy] = useState("");
  const { file, seconds } = recording;
  const dismiss = () => browser.send({ type: "dismissRecording", thread });
  return (
    <div className="wb-bar wb-saved" role="status">
      <Video />
      <span className="fill clip" data-tip={file}>
        Recording saved · {Math.floor(seconds / 60)}:{String(seconds % 60).padStart(2, "0")}
      </span>
      <button
        onClick={() => {
          attach(thread, { name: file.split(/[\\/]/).at(-1)!, text: recordingPrompt(recording) });
          dismiss();
        }}
      >
        Add to message
      </button>
      <button
        data-tip={copied === file ? "Copied" : "Copy path"}
        aria-label="Copy path"
        onClick={() =>
          void navigator.clipboard.writeText(file).then(
            () => copy(file),
            () => {},
          )
        }
      >
        {copied === file ? <Check /> : <Copy />}
      </button>
      {desktop && (
        <button
          data-tip
          aria-label="Show in folder"
          onClick={() => browser.send({ type: "revealRecording", thread })}
        >
          <FolderOpen />
        </button>
      )}
      <button data-tip aria-label="Dismiss" onClick={dismiss}>
        <X />
      </button>
    </div>
  );
}
