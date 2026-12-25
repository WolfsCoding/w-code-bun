import type { ReactNode } from "react";
import { X } from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { snapShotName, type SnapShotNode, type SnapShotSource } from "../../../packages/snapshots";
import { Modal } from "../ui/dialogs";
import { useAttachmentFile } from "./useAttachmentFile";
import "./snapShots.css";

function lines(node: SnapShotNode, depth = 0): string[] {
  const { role, name, value, children = [] } = node;
  return [
    "  ".repeat(depth) +
      [role, name && JSON.stringify(name), value && "= " + value].filter(Boolean).join(" "),
    ...children.flatMap((child) => lines(child, depth + 1)),
  ];
}

type SnapShotProps = { file: Attachment; source: SnapShotSource };

/** A SnapShot in the draft. It opens to show everything that goes along with the message. */
export function SnapShotChip({
  file,
  source,
  disabled,
  open,
  remove,
}: SnapShotProps & { disabled: boolean; open: () => void; remove: () => void }) {
  const name = snapShotName(source);
  return (
    <span className="chat-snapshot">
      <button data-tip="Show what is sent" aria-label={"SnapShot of " + name} onClick={open}>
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
    </span>
  );
}

export function SnapShotView({
  file,
  source,
  tools,
  close,
}: SnapShotProps & { tools?: ReactNode; close: () => void }) {
  const whole = useAttachmentFile(file).file;
  const name = snapShotName(source);
  return (
    <Modal label={"SnapShot of " + name} className="chat-snapshot-view" close={close}>
      <div className="row">
        <h2 className="clip fill">{name}</h2>
        {tools}
        <button data-tip aria-label="Close" onClick={close}>
          <X />
        </button>
      </div>
      <img src={whole?.url ?? file.image} alt={"Picture of " + name} />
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
  );
}
