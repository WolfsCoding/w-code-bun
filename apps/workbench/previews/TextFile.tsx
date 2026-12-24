import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { PreviewFile } from "../../../packages/protocol";
import { showInEditor } from "../../../packages/editor";
import { nameOf } from "../app/state";
import { sizeOf, usePreviewFile } from "./previewFile";
import { decodeText, textRows } from "./text";
import "./previews.css";

const maxSize = 100 * 1024 * 1024;
/** Browsers stop laying out an element somewhere above this. */
const maxHeight = 15_000_000;

type Look = { path: string; theme: string; fontSize: number };
type Loaded = ReturnType<typeof textRows> & { text: string; encoding: string };

function useLoaded(file?: PreviewFile) {
  const [loaded, set] = useState<Loaded>();
  const [error, fail] = useState("");
  const tooLarge = !!file && file.size > maxSize;
  useEffect(() => {
    if (!file || tooLarge) return;
    const stop = new AbortController();
    fetch(file.url, { signal: stop.signal })
      .then(async (response) => {
        if (!response.ok) throw Error("This file could not be read.");
        const read = decodeText(new Uint8Array(await response.arrayBuffer()));
        if (!read) throw Error("Binary file");
        if (stop.signal.aborted) return;
        fail("");
        set({ ...read, ...textRows(read.text) });
      })
      .catch((error) => !stop.signal.aborted && fail(error.message));
    return () => stop.abort();
  }, [file, tooLarge]);
  return { loaded, error: tooLarge ? "Files over 100 MB are too large to show here." : error };
}

/** Text that the editor does not take, to read and copy. Give it the path as its key. */
export function TextFile({
  workspace,
  revision,
  active,
  ...look
}: Look & { workspace: string; revision: number; active: boolean }) {
  const { file, error } = usePreviewFile(workspace, look.path, revision);
  const { loaded, error: unread } = useLoaded(file);
  const [target, aim] = useState<{ line: number }>();
  useEffect(
    () => (active ? showInEditor({ reveal: (line) => aim({ line }), action: () => {} }) : undefined),
    [active],
  );
  if (error || unread) return <div className="welcome">{error || unread}</div>;
  if (!file || !loaded) return <div className="welcome">Opening file…</div>;
  return <Rows {...look} {...{ loaded, target }} size={file.size} />;
}

/** Only the rows near the visible ones are in the page. */
function Rows({
  path,
  theme,
  fontSize,
  loaded,
  target,
  size,
}: Look & { loaded: Loaded; target?: { line: number }; size: number }) {
  const { lines, row, longest, count, text, encoding } = loaded;
  const [shown, show] = useState({ first: 0, count: 60, top: 0 });
  const [all, selectAll] = useState(false);
  const view = useRef<HTMLDivElement>(null);
  const rowHeight = Math.round(fontSize * 1.35);
  const full = lines.length * rowHeight;
  const height = Math.min(full, maxHeight);
  /** How many pixels of text one pixel of the scroll bar stands for. */
  const scale = (client: number) => (full > height ? (full - client) / (height - client) : 1);
  function measure() {
    const { scrollTop, clientHeight } = view.current!;
    const at = scrollTop * scale(clientHeight);
    // Steps of ten rows, so most scroll events change nothing.
    const first = Math.max(0, Math.floor(at / rowHeight / 10) * 10 - 10);
    const count = Math.ceil(clientHeight / rowHeight / 10) * 10 + 30;
    const top = scrollTop + first * rowHeight - at;
    show((old) =>
      old.first === first && old.count === count && old.top === top ? old : { first, count, top },
    );
  }
  useLayoutEffect(() => {
    measure();
    const observer = new ResizeObserver(measure);
    observer.observe(view.current!);
    return () => observer.disconnect();
  }, [loaded, rowHeight]);
  useLayoutEffect(() => {
    if (!target) return;
    const { clientHeight } = view.current!;
    const at = lines.indexOf(Math.min(target.line, count)) * rowHeight;
    view.current!.scrollTop = (at - clientHeight / 2) / scale(clientHeight);
    measure();
  }, [target]);
  const digits = String(count).length;
  return (
    <div className="preview-text">
      <div
        ref={view}
        className="we-editor"
        data-theme={theme}
        data-all={all}
        style={{ fontSize, lineHeight: rowHeight + "px" }}
        role="region"
        aria-label={"Text of " + nameOf(path)}
        tabIndex={0}
        onScroll={measure}
        onPointerDown={() => selectAll(false)}
        onKeyDown={(e) => {
          if (e.key.toLowerCase() !== "a" || !(e.ctrlKey || e.metaKey) || e.altKey || e.shiftKey) return;
          e.preventDefault();
          getSelection()?.selectAllChildren(e.currentTarget);
          selectAll(true);
        }}
        onCopy={(e) => {
          if (!all) return;
          e.preventDefault();
          e.clipboardData.setData("text/plain", text);
        }}
      >
        <div style={{ height, minWidth: `calc(${longest + digits}ch + 60px)` }}>
          <div style={{ transform: `translateY(${shown.top}px)` }}>
            {lines.slice(shown.first, shown.first + shown.count).map((line, i) => (
              <div
                key={shown.first + i}
                className="preview-line"
                data-target={(line > 0 && line === target?.line) || undefined}
              >
                <span data-line={line || ""} style={{ width: `calc(${digits}ch + 44px)` }} />
                {row(shown.first + i) + "\n"}
              </div>
            ))}
          </div>
        </div>
      </div>
      <footer className="row preview-bar">
        {[
          "Read-only",
          count.toLocaleString() + (count === 1 ? " line" : " lines"),
          sizeOf(size),
          encoding,
        ].join(" · ")}
      </footer>
    </div>
  );
}
