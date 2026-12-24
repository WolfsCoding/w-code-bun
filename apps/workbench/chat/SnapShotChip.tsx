import { useState } from "react";
import { X } from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { snapShotName, type SnapShotNode, type SnapShotSource } from "../../../packages/snapshots";
import { Modal } from "../ui/dialogs";
import "./snapShots.css";

function lines(node: SnapShotNode, depth = 0): string[] {
  const { role, name, value, children = [] } = node;
  return [
    "  ".repeat(depth) +
      [role, name && JSON.stringify(name), value && "= " + value].filter(Boolean).join(" "),
    ...children.flatMap((child) => lines(child, depth + 1)),
  ];
}

/** A SnapShot in the draft. It opens to show everything that goes along with the message. */
export function SnapShotChip({
  file,
  source,
  disabled,
  remove,
}: {
  file: Attachment;
  source: SnapShotSource;
  disabled: boolean;
  remove: () => void;
}) {
  const [open, show] = useState(false);
  const name = snapShotName(source);
  return (
    <span className="chat-snapshot">
      <button data-tip="Show what is sent" aria-label={"SnapShot of " + name} onClick={() => show(true)}>
        <img src={file.image} alt="" />
        {source.icon && <img className="chat-snapshot-icon" src={source.icon} alt="" />}
        <span className="clip">
          {source.app || name}
          {source.app && source.title && <small className="clip">{source.title}</small>}
        </span>
      </button>
      <button data-tip aria-label="Remove SnapShot" disabled={disabled} onClick={remove}>
        <X />
      </button>
      {open && (
        <Modal label={"SnapShot of " + name} className="chat-snapshot-view" close={() => show(false)}>
          <div className="row">
            <h2 className="clip fill">{name}</h2>
            <button data-tip aria-label="Close" onClick={() => show(false)}>
              <X />
            </button>
          </div>
          <img src={file.image} alt={"Picture of " + name} />
          <h3>App text</h3>
          {source.text ? (
            <>
              <p>
                {source.text.truncated
                  ? "Goes along with the picture. The app has more text than fits."
                  : "Goes along with the picture."}
              </p>
              <pre tabIndex={0}>{lines(source.text.root).join("\n")}</pre>
            </>
          ) : (
            <p>Only the picture and the name above go along.</p>
          )}
        </Modal>
      )}
    </span>
  );
}
