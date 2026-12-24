import { useState, type ReactNode } from "react";
import { Folder, KeyRound, MessageSquare, Play, X } from "lucide-react";
import type { Attachment } from "../../../packages/protocol";
import { FileIcon } from "../explorer/FileIcon";
import { nameOf } from "../app/state";
import { attachmentLabel } from "./attachments";
import { attachmentSize, isVideo, isViewable } from "./AttachmentViewer";
import { SnapShotChip } from "./SnapShotChip";
import { useAttachmentFile } from "./useAttachmentFile";
import { grown } from "./reply/grown";
import "./attachments.css";

export type View = (items: Attachment[], index: number) => void;

function Icon({ item }: { item: Attachment }) {
  if (item.folder) return <Folder />;
  if (item.secret) return <KeyRound />;
  if (item.comment !== undefined) return <MessageSquare />;
  return <FileIcon path={item.name} />;
}

/** The first frame of a video. A paired device cannot load it and sees the sign alone. */
function Frame({ item }: { item: Attachment }) {
  const { file } = useAttachmentFile(item);
  return (
    <>
      {file && <video src={file.url} muted playsInline preload="metadata" aria-hidden="true" />}
      <Play />
    </>
  );
}

/** What the unsent message holds. A click opens it, and each has a button that removes it. */
export function DraftAttachments({
  items,
  disabled,
  view,
  remove,
  children,
}: {
  items: Attachment[];
  disabled: boolean;
  view: View;
  remove: (index: number) => void;
  children?: ReactNode;
}) {
  return (
    <div className="chat-files scroll">
      {items.map((item, i) => {
        if (item.source)
          return (
            <SnapShotChip
              key={i}
              {...{ file: item, source: item.source, disabled }}
              open={() => view(items, i)}
              remove={() => remove(i)}
            />
          );
        const { name, image, comment, text } = item;
        // An element picked in the browser is known by its name, not by how it looks.
        const picture = (!!image && text === undefined) || isVideo(item);
        const label =
          comment === undefined ? "Remove attachment · " + name : "Remove comment · " + comment;
        return (
          <span key={i} className={picture ? "chat-file picture" : "chat-file"}>
            {isViewable(item) ? (
              <button
                data-tip={picture ? name : (comment ?? true)}
                aria-label={name}
                onClick={() => view(items, i)}
              >
                {image ? (
                  <img src={image} alt="" />
                ) : picture ? (
                  <Frame item={item} />
                ) : (
                  <Icon item={item} />
                )}
                {!picture && <span className="clip">{name}</span>}
              </button>
            ) : (
              <span className="row" data-tip={name}>
                <Icon item={item} />
                <span className="clip">{name}</span>
              </span>
            )}
            <button data-tip aria-label={label} disabled={disabled} onClick={() => remove(i)}>
              <X />
            </button>
          </span>
        );
      })}
      {children}
    </div>
  );
}

/** A sent picture: the small preview first, then the file itself. */
function Picture({ item, alone }: { item: Attachment; alone: boolean }) {
  const { file } = useAttachmentFile(item);
  const [ready, show] = useState(false);
  const [shape, setShape] = useState<number>();
  const height = shape && Math.min(192, 360 / shape);
  return (
    <>
      <img
        src={item.image}
        alt=""
        style={
          alone && shape ? { aspectRatio: shape, width: height! * shape, height: "auto" } : undefined
        }
        onLoad={({ currentTarget }) => {
          setShape(currentTarget.naturalWidth / currentTarget.naturalHeight);
          grown(currentTarget);
        }}
      />
      {file && file.url !== item.image && (
        <img
          className="whole"
          src={file.url}
          alt=""
          loading="lazy"
          decoding="async"
          hidden={!ready}
          onLoad={() => show(true)}
        />
      )}
    </>
  );
}

const kindOf = (name: string) => /\.([a-z0-9]{1,8})$/i.exec(name)?.[1].toUpperCase();
/** A message with more files than this shows one fewer, and the rest after a click. */
const shownFiles = 4;

/** What a sent message brought along. */
export function SentAttachments({ items, view }: { items: Attachment[]; view: View }) {
  const [all, showAll] = useState(false);
  const pictures = items.filter((item) => item.image || isVideo(item));
  const files = items.filter((item) => !pictures.includes(item));
  const folds = files.length > shownFiles;
  const shown = folds && !all ? files.slice(0, shownFiles - 1) : files;
  return (
    <div className="chat-sent">
      {pictures.length > 0 && (
        <div className="chat-sent-pictures" data-alone={pictures.length === 1}>
          {pictures.map((item, i) => (
            <button
              key={i}
              data-tip={attachmentLabel(item)}
              aria-label={"Open " + item.name}
              onClick={() => view(items, items.indexOf(item))}
            >
              {item.image ? (
                <Picture item={item} alone={pictures.length === 1} />
              ) : (
                <Frame item={item} />
              )}
            </button>
          ))}
        </div>
      )}
      {shown.map((item, i) => {
        const detail =
          item.comment ??
          (item.folder
            ? "Folder"
            : item.secret
              ? "Secret"
              : [kindOf(item.name), attachmentSize(item)].filter(Boolean).join(" · "));
        const content = (
          <>
            <Icon item={item} />
            <span className="fill">
              <span className="clip">
                {item.folder ? nameOf(item.name.replaceAll("\\", "/")) : item.name}
              </span>
              <small className="clip">{detail}</small>
            </span>
          </>
        );
        return isViewable(item) ? (
          <button
            key={i}
            className="chat-sent-file"
            aria-label={"Open " + item.name}
            data-tip={item.comment ?? item.name}
            onClick={() => view(items, items.indexOf(item))}
          >
            {content}
          </button>
        ) : (
          <div key={i} className="chat-sent-file" data-tip={item.name}>
            {content}
          </div>
        );
      })}
      {folds && (
        <button className="chat-sent-more" aria-expanded={all} onClick={() => showAll(!all)}>
          {all ? "Show less" : `Show ${files.length - shown.length} more`}
        </button>
      )}
    </div>
  );
}
