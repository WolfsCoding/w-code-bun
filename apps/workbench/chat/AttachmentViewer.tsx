import { useState } from "react";
import { ChevronLeft, ChevronRight, Download, FolderOpen, Pencil } from "lucide-react";
import type { Attachment, PreviewFile } from "../../../packages/protocol";
import { call } from "../app/api";
import { FileView, useText } from "../previews/FilePreview";
import { sizeOf } from "../previews/previewFile";
import { previewOf } from "../previews/kinds";
import { CodeBlock } from "../previews/MarkdownPreview";
import { redrawn } from "./files";
import { ImageDrawing } from "./ImageDrawing";
import { Copy } from "./reply/Copy";
import { Viewer } from "./reply/images";
import { SnapShotView } from "./SnapShotChip";
import { useAttachmentFile, type LoadedFile } from "./useAttachmentFile";
import "./attachments.css";

/** Attachments of one message, and the one that is open. */
export type Viewed = { items: Attachment[]; index: number; unsent?: boolean };

/** A folder is only a path, and a secret stays closed. */
export const isViewable = ({ folder, secret }: Attachment) => !folder && !secret;
export const isVideo = ({ file, name, image }: Attachment) =>
  !!file && !image && previewOf(name) === "video";
export function attachmentSize({ size, text }: Attachment) {
  const bytes = size ?? (text === undefined ? undefined : new Blob([text]).size);
  return bytes === undefined ? "" : sizeOf(bytes);
}

const longText = 200_000;
/** Coloring a long file would hold up the window, so only its start is shown. */
function PlainText({ text, name }: { text: string; name: string }) {
  const long = text.length > longText;
  return (
    <div className="scroll chat-viewer-text" tabIndex={0} role="region" aria-label={name}>
      <CodeBlock
        text={long ? text.slice(0, longText) : text}
        language={/\.([^./\\]+)$/.exec(name)?.[1]}
      />
      {long && <p>This is the start of a long file.</p>}
    </div>
  );
}
function TextFile({ file, name }: { file: PreviewFile; name: string }) {
  const read = useText(file);
  if (!read) return <div className="welcome">Opening preview…</div>;
  if (read.text === undefined) return <div className="welcome">There is no preview for this file.</div>;
  return <PlainText text={read.text} name={name} />;
}

const inert = { open() {}, activate() {} };
function Content({ item, file, error }: { item: Attachment } & LoadedFile) {
  const { name, text, comment } = item;
  if (comment !== undefined)
    return (
      <div className="scroll chat-viewer-comment" tabIndex={0} role="region" aria-label={name}>
        <CodeBlock text={text ?? ""} language="diff" />
        <p>{comment}</p>
      </div>
    );
  if (text !== undefined && !item.file) {
    const kind = previewOf(name);
    return kind === "markdown" || kind === "table" || kind === "notebook" ? (
      <FileView file={{ url: "", size: 0 }} path={name} text={text} {...inert} />
    ) : (
      <PlainText text={text} name={name} />
    );
  }
  if (error) return <div className="welcome">{error}</div>;
  if (!file) return <div className="welcome">Opening preview…</div>;
  const kind = previewOf(name);
  // A page would run its scripts, so its source is shown, as for a short one.
  return kind && kind !== "html" ? (
    <FileView key={file.url} file={file} path={name} {...inert} />
  ) : (
    <TextFile key={file.url} file={file} name={name} />
  );
}

async function save({ name, text, file: copy = name }: Attachment, file?: PreviewFile) {
  const link = document.createElement("a");
  // The page's policy lets a link open a data URL, but not fetch() it.
  link.href = file?.url.startsWith("data:")
    ? file.url
    : URL.createObjectURL(file ? await (await fetch(file.url)).blob() : new Blob([text ?? ""]));
  link.download = copy.split(/[\\/]/).at(-1)!;
  link.click();
  setTimeout(() => URL.revokeObjectURL(link.href), 1000);
}

/** Shows attachments one at a time, over the whole window. */
export function AttachmentViewer({
  items: all,
  index: start,
  desktop,
  replace,
  close,
}: Omit<Viewed, "unsent"> & {
  desktop: boolean;
  /** Changes an attachment of the unsent message. A sent one stays as it is. */
  replace?: (item: Attachment, next: Attachment) => void;
  close: () => void;
}) {
  // A SnapShot opens in a view of its own.
  const items = all[start].source ? [all[start]] : all.filter((a) => isViewable(a) && !a.source);
  const [index, setIndex] = useState(items.indexOf(all[start]));
  const item = items[index];
  const { file, error } = useAttachmentFile(item);
  const { name, image, text, comment } = item;
  const [failed, fail] = useState<string>();
  const [drawing, draw] = useState(false);
  const move = (by: number) => {
    fail(undefined);
    setIndex((index + by + items.length) % items.length);
  };
  const picture = !!image && !error;
  if (drawing && replace && file)
    return (
      <ImageDrawing
        src={file.url}
        name={name}
        save={async (drawn) => replace(item, await redrawn(item, drawn))}
        close={() => draw(false)}
      />
    );
  const pencil = replace && picture && file && (
    <button data-tip aria-label="Draw on image" onClick={() => draw(true)}>
      <Pencil />
    </button>
  );
  if (item.source) return <SnapShotView file={item} source={item.source} tools={pencil} close={close} />;
  const tools = (
    <>
      <small>{attachmentSize(item)}</small>
      {items.length > 1 && (
        <>
          <small>
            {index + 1} / {items.length}
          </small>
          <button data-tip aria-label="Previous attachment" onClick={() => move(-1)}>
            <ChevronLeft />
          </button>
          <button data-tip aria-label="Next attachment" onClick={() => move(1)}>
            <ChevronRight />
          </button>
        </>
      )}
      {pencil}
      {text !== undefined && <Copy text={text} title="Copy text" />}
      {!desktop && comment === undefined && (file || !item.file) && (
        <button
          data-tip
          aria-label="Download"
          onClick={() => void save(item, file).catch(() => fail("The download failed."))}
        >
          <Download />
        </button>
      )}
      {/* The app's own window cannot save a download. */}
      {desktop && item.file && file && (
        <button
          data-tip
          aria-label="Show in folder"
          onClick={() => void call("revealAttachment", item.file!).catch((error) => fail(error.message))}
        >
          <FolderOpen />
        </button>
      )}
    </>
  );
  return (
    <div
      className="chat-viewer-keys"
      onKeyDown={(e) => {
        if (items.length < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        // These keys seek in a player and scroll a text.
        if (e.target instanceof Element && e.target.closest("video, audio, [role=region]")) return;
        e.preventDefault();
        move(e.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <Viewer title={failed ?? name} tools={tools} close={close} zoom={picture}>
        {picture ? (
          <img key={index} src={file?.url ?? image} alt={name} />
        ) : (
          <Content key={index} {...{ item, file, error }} />
        )}
      </Viewer>
    </div>
  );
}
