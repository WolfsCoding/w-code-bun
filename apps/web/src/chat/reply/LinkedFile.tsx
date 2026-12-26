import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { SquarePen, X } from "@w-code/icons";
import { useWorkspace } from "../../app/workspace";
import { hasSource, previewOf } from "../../previews/kinds";
import { MediaPreview } from "../../previews/MediaPreview";
import "../../previews/previews.css";
import type { PreviewFile } from "@w-code/contracts";
import { Modal } from "../../ui/dialogs";
import { Copy } from "./Copy";
import { Highlighted } from "./Highlighted";
import type { FileLink } from "./paths";
import { takeOut } from "./takeOut";

/** The editor's limit for a text file. */
const maxText = 1024 * 1024;

/** Whether a file can be shown here, by its name. The editor has previews for more kinds. */
export const viewable = (path: string) =>
  hasSource(path) || ["image", "audio", "video"].includes(previewOf(path)!);

type Shown = PreviewFile & { file: string; text?: string };

async function textOf({ url, size }: PreviewFile, signal: AbortSignal) {
  if (size > maxText) throw Error("File too large (1 MiB maximum)");
  const response = await fetch(url, { signal });
  if (!response.ok) throw Error("This file could not be read.");
  const bytes = new Uint8Array(await response.arrayBuffer());
  try {
    if (bytes.includes(0)) throw Error();
    return new TextDecoder("utf-8", { fatal: true }).decode(bytes).replaceAll("\r\n", "\n");
  } catch {
    throw Error("This file is not text.");
  }
}

function Text({ text, path, line }: { text: string; path: string; line?: number }) {
  const box = useRef<HTMLDivElement>(null);
  const mark = useRef<HTMLDivElement>(null);
  const count = text.split("\n").length - (text.endsWith("\n") ? 1 : 0);
  useLayoutEffect(() => {
    if (mark.current) box.current!.scrollTop = mark.current.offsetTop - box.current!.clientHeight / 2;
  }, []);
  return (
    <div className="chat-file-text" tabIndex={0} data-initial-focus ref={box}>
      {line && line <= count && (
        <div ref={mark} className="chat-file-line" style={{ top: `calc(${line - 1} * 1lh)` }} />
      )}
      <pre aria-hidden="true">{Array.from({ length: count }, (_, i) => i + 1).join("\n")}</pre>
      <pre>
        <Highlighted text={text} path={path} />
      </pre>
    </div>
  );
}

/** A file a reply links to. The editor opens only files of the project, so one from outside has no `edit`. */
export function LinkedFile({
  file: { named, path: own, line },
  desktop,
  edit,
  close,
}: {
  file: FileLink;
  desktop?: boolean;
  edit?: () => void;
  close: () => void;
}) {
  const ws = useWorkspace();
  const [shown, show] = useState<Shown>();
  const [error, fail] = useState("");
  const kind = previewOf(named);
  const media = kind === "audio" || kind === "video" ? kind : undefined;
  useEffect(() => {
    const stop = new AbortController();
    async function read() {
      const file = await ws.call("replyFile", named);
      if (media || kind === "image") return stop.signal.aborted || show(file);
      try {
        const text = await textOf(file, stop.signal);
        if (!stop.signal.aborted) show({ ...file, text });
      } catch (error) {
        // The editor also reads longer files and other encodings.
        if (!edit) throw error;
        if (!stop.signal.aborted) edit();
      }
    }
    read().catch((error) => stop.signal.aborted || fail(error.message));
    return () => stop.abort();
  }, [ws, named, media, kind]);
  const path = own ?? shown?.file ?? named;
  const { label, icon, run } = takeOut(ws, named, desktop);
  return (
    <Modal
      label={(own === undefined ? "File outside the project: " : "File: ") + path}
      className="chat-viewer"
      close={close}
    >
      <header className="row">
        <span className="fill clip" data-tip={path}>
          {path}
        </span>
        <small>Read-only</small>
        <Copy text={shown?.file ?? path} title="Copy path" />
        {edit && (
          <button data-tip aria-label="Open in editor" onClick={edit}>
            <SquarePen />
          </button>
        )}
        <button
          data-tip
          aria-label={label}
          onClick={() => void run().catch((error) => fail(error.message))}
        >
          {icon}
        </button>
        <button data-tip aria-label="Close" onClick={close}>
          <X />
        </button>
      </header>
      {error ? (
        <div className="welcome" role="alert">
          {error}
        </div>
      ) : !shown ? (
        <div className="welcome">Opening file…</div>
      ) : shown.text !== undefined ? (
        <Text text={shown.text} path={path} line={line} />
      ) : media ? (
        <MediaPreview file={shown} path={path} kind={media} />
      ) : (
        <div className="chat-file-image">
          <img src={shown.url} alt={path} onError={() => fail("This image cannot be shown.")} />
        </div>
      )}
    </Modal>
  );
}
