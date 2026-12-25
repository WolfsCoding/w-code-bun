import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { X } from "lucide-react";
import { useWorkspace } from "../../app/workspace";
import { previewOf } from "../../previews/kinds";
import { MediaPreview } from "../../previews/MediaPreview";
import "../../previews/previews.css";
import type { PreviewFile } from "../../../../packages/protocol";
import { Modal } from "../../ui/dialogs";
import { Copy } from "./Copy";
import { Highlighted } from "./Highlighted";
import type { FileLink } from "./paths";
import { takeOut } from "./takeOut";

/** The editor's limit for a text file. */
const maxText = 1024 * 1024;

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

/** A file outside the project that a reply links to. It opens here because the editor could change it. */
export function OutsideFile({
  file: { named, line },
  desktop,
  close,
}: {
  file: FileLink;
  desktop?: boolean;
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
      const text = media || kind === "image" ? undefined : await textOf(file, stop.signal);
      if (!stop.signal.aborted) show({ ...file, text });
    }
    read().catch((error) => stop.signal.aborted || fail(error.message));
    return () => stop.abort();
  }, [ws, named, media, kind]);
  const path = shown?.file ?? named;
  const { label, icon, run } = takeOut(ws, named, desktop);
  return (
    <Modal label={"File outside the project: " + path} className="chat-viewer" close={close}>
      <header className="row">
        <span className="fill clip" data-tip={path}>
          {path}
        </span>
        <small>Read-only</small>
        <Copy text={path} title="Copy path" />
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
