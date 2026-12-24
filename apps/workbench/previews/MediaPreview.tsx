import { useEffect, useId, useState } from "react";
import type { PreviewFile } from "../../../packages/protocol";
import { nameOf } from "../app/state";

/** A removed player keeps its download open until its source is taken away. */
export const endDownload = (player: HTMLMediaElement | null) => () => {
  player?.removeAttribute("src");
  player?.load();
};

/** Plays an audio or video file. The host sends the parts the player asks for. */
export function MediaPreview({
  file,
  path,
  kind,
}: {
  file: PreviewFile;
  path: string;
  kind: "audio" | "video";
}) {
  const [failed, fail] = useState(false);
  if (failed) return <div className="welcome">This file cannot be played here.</div>;
  const Player = kind;
  return (
    <div className="preview-media">
      <Player
        controls
        preload="metadata"
        src={file.url}
        aria-label={nameOf(path)}
        onError={() => fail(true)}
        ref={endDownload}
      />
    </div>
  );
}

const maxFont = 10 * 1024 * 1024;

export function FontPreview({ file }: { file: PreviewFile }) {
  const family = "preview" + useId().replace(/\W/g, "");
  const [state, setState] = useState<"loading" | "ready" | "failed">("loading");
  const large = file.size > maxFont;
  useEffect(() => {
    if (large) return;
    const stop = new AbortController();
    let face: FontFace | undefined;
    fetch(file.url, { signal: stop.signal })
      .then(async (response) => {
        const next = await new FontFace(family, await response.arrayBuffer()).load();
        if (stop.signal.aborted) return;
        document.fonts.add((face = next));
        setState("ready");
      })
      .catch(() => stop.signal.aborted || setState("failed"));
    return () => {
      stop.abort();
      if (face) document.fonts.delete(face);
    };
  }, [file.url, large, family]);
  if (large) return <div className="welcome">Font previews are limited to 10 MB.</div>;
  if (state === "failed") return <div className="welcome">This font is damaged or not supported.</div>;
  if (state === "loading") return <div className="welcome">Opening preview…</div>;
  return (
    <div className="preview-scroll" tabIndex={0} role="region" aria-label="Font preview">
      <div className="preview-font" style={{ fontFamily: family }}>
        <p style={{ fontSize: 24 }}>
          ABCDEFGHIJKLMNOPQRSTUVWXYZ
          <br />
          abcdefghijklmnopqrstuvwxyz
          <br />
          {"0123456789 !?&@#%(){}[]"}
        </p>
        {[12, 16, 24, 40, 64].map((size) => (
          <p key={size} style={{ fontSize: size }}>
            <small>{size} px</small>
            The quick brown fox jumps over the lazy dog.
          </p>
        ))}
      </div>
    </div>
  );
}
