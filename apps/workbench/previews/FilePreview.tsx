import { useEffect, useRef, useState } from "react";
import type { PreviewFile } from "../../../packages/protocol";
import { callIn } from "../app/api";
import { nameOf } from "../app/state";
import { hasSource, previewOf } from "./kinds";
import { MarkdownPreview } from "./MarkdownPreview";
import { FontPreview, MediaPreview } from "./MediaPreview";
import { NotebookPreview } from "./NotebookPreview";
import { TablePreview } from "./TablePreview";
import "./previews.css";

/** What a preview reads of a file that the editor does not hold. */
const maxText = 10 * 1024 * 1024;

export type PreviewProps = {
  path: string;
  /** The root the file belongs to. */
  workspace: string;
  /** Changes when files in the workspace may have. */
  revision: number;
  /** The text in the editor, with edits that are not saved. Missing for files it cannot open. */
  text?: string;
  /** Whether the text has edits that the file on disk lacks. */
  dirty: boolean;
  open: (path: string, line?: number) => void;
  /** Tells that the user works in this preview. */
  activate: () => void;
};
type ViewProps = Pick<PreviewProps, "path" | "text" | "open" | "activate">;

export const sizeOf = (bytes: number) =>
  bytes < 1024
    ? bytes + " B"
    : bytes < 1024 * 1024
      ? Math.round(bytes / 1024) + " KB"
      : (bytes / 1024 / 1024).toFixed(1) + " MB";
const Message = ({ children }: { children: React.ReactNode }) => (
  <div className="welcome">{children}</div>
);

function ImagePreview({ file, path }: { file: PreviewFile; path: string }) {
  const [size, setSize] = useState("");
  const [failed, fail] = useState("");
  const [actual, setActual] = useState(false);
  return (
    <div className="preview-image" data-actual={actual}>
      <div>
        {failed === file.url ? (
          <Message>This image cannot be shown.</Message>
        ) : (
          <img
            src={file.url}
            alt={nameOf(path)}
            decoding="async"
            onLoad={({ currentTarget: { naturalWidth, naturalHeight } }) =>
              setSize(`${naturalWidth} × ${naturalHeight}`)
            }
            onError={() => fail(file.url)}
          />
        )}
      </div>
      <footer className="row preview-bar">
        <span className="fill">{[size, sizeOf(file.size)].filter(Boolean).join(" · ")}</span>
        <button aria-pressed={actual} onClick={() => setActual(!actual)}>
          Actual size
        </button>
      </footer>
    </div>
  );
}

function FramePreview({ file, path, activate }: { file: PreviewFile } & ViewProps) {
  const frame = useRef<HTMLIFrameElement>(null);
  const activated = useRef(activate);
  activated.current = activate;
  useEffect(() => {
    // A click in a frame reaches this page only as a loss of focus.
    const blur = () => {
      if (document.activeElement === frame.current) activated.current();
    };
    window.addEventListener("blur", blur);
    return () => window.removeEventListener("blur", blur);
  }, []);
  const label = "Preview of " + nameOf(path);
  if (previewOf(path) === "html")
    return (
      <iframe key={file.url} ref={frame} aria-label={label} src={file.url} sandbox="allow-scripts" />
    );
  // The browser's PDF viewer does not start in a sandbox. The host says that the file is a PDF
  // and nothing else, so no page can run here.
  return navigator.pdfViewerEnabled ? (
    <iframe key={file.url} ref={frame} aria-label={label} src={file.url} />
  ) : (
    <Message>This window has no PDF viewer.</Message>
  );
}

/** Reads the start of a file for a preview, when the editor does not hold it. */
export function useText(
  file: PreviewFile,
  held?: string,
): { text?: string; error?: string } | undefined {
  const [read, set] = useState<{ text?: string; error?: string }>();
  const skip = held !== undefined;
  useEffect(() => {
    if (skip) return;
    const stop = new AbortController();
    const range = file.size > maxText ? { range: `bytes=0-${maxText - 1}` } : undefined;
    fetch(file.url, { headers: range, signal: stop.signal })
      .then(async (response) => {
        if (!response.ok) throw Error("This file could not be read.");
        const text = await response.text();
        if (text.slice(0, 10_000).includes("\0")) throw Error("This file is not text.");
        set({ text });
      })
      .catch((error) => {
        if (!stop.signal.aborted) set({ error: error.message });
      });
    return () => stop.abort();
  }, [file.url, skip]);
  return skip ? { text: held } : read;
}

/** Whether the preview is drawn from the text, which the editor may hold. */
const showsText = (path: string) => /^(?:markdown|table|notebook)$/.test(previewOf(path) ?? "");

function TextPreview({ file, ...props }: { file: PreviewFile } & ViewProps) {
  const { path, open } = props;
  const read = useText(file, props.text);
  if (!read) return <Message>Opening preview…</Message>;
  if (read.text === undefined) return <Message>{read.error}</Message>;
  if (previewOf(path) === "markdown")
    return <MarkdownPreview text={read.text} url={file.url} {...{ path, open }} />;
  if (previewOf(path) === "notebook")
    return props.text === undefined && file.size > maxText ? (
      <Message>Notebook previews are limited to 10 MB.</Message>
    ) : (
      <NotebookPreview text={read.text} url={file.url} {...{ path, open }} />
    );
  return (
    <TablePreview
      text={read.text}
      path={path}
      partial={props.text === undefined && file.size > maxText}
    />
  );
}

/** Shows a file as what it is instead of its text. Give it the path as its key. */
export function FilePreview(props: PreviewProps) {
  const { path, workspace, revision, dirty } = props;
  const [file, setFile] = useState<PreviewFile>();
  const [error, setError] = useState("");
  useEffect(() => {
    let alive = true;
    callIn(workspace, "previewFile", path).then(
      (next) => {
        if (!alive) return;
        setError("");
        setFile((old) => (old?.url === next.url ? old : next));
      },
      (error) => alive && setError(error.message),
    );
    return () => {
      alive = false;
    };
  }, [workspace, path, revision]);
  if (error) return <Message>{error}</Message>;
  if (!file) return <Message>Opening preview…</Message>;
  return (
    <div className="preview">
      {dirty && !showsText(path) && hasSource(path) && (
        <div className="preview-bar">This preview shows the saved file.</div>
      )}
      <FileView file={file} {...props} />
    </div>
  );
}

/** Shows a file the host gave an address for. Its name says how. */
export function FileView({ file, ...props }: { file: PreviewFile } & ViewProps) {
  const { path } = props;
  const kind = previewOf(path);
  if (showsText(path)) return <TextPreview file={file} {...props} />;
  if (kind === "image") return <ImagePreview {...{ file, path }} />;
  if (kind === "audio" || kind === "video")
    return <MediaPreview key={file.url} {...{ file, path, kind }} />;
  if (kind === "font") return <FontPreview key={file.url} file={file} />;
  return <FramePreview file={file} {...props} />;
}
