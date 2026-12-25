import { useEffect, useState, type ReactNode } from "react";
import { TriangleAlert } from "@w-code/icons";
import { useWorkspace } from "../../app/workspace";
import { previewOf } from "../../previews/kinds";
import { endDownload } from "../../previews/MediaPreview";

/** Whether an address names a sound or a video. */
export function mediaKind(src: string) {
  const kind = previewOf(src.replace(/[?#].*$/, ""));
  return kind === "audio" || kind === "video" ? kind : undefined;
}

/**
 * Plays a sound or video in a reply. `named` is the file of this computer it is, and the host sends
 * the parts the player asks for. Another site hears of it only once the user presses play.
 */
export function ReplyMedia({
  kind,
  src,
  named,
  name,
  children,
}: {
  kind: "audio" | "video";
  src: string;
  named?: string;
  name: string;
  children: ReactNode;
}) {
  const { call } = useWorkspace();
  const [url, setUrl] = useState(named === undefined ? src : undefined);
  const [failed, fail] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (named === undefined) return;
    let live = true;
    call("replyFile", named).then(
      (file) => live && setUrl(file.url),
      () => live && fail(true),
    );
    return () => {
      live = false;
    };
  }, [call, named, attempt]);
  const Player = kind;
  return (
    <span className="chat-media">
      {failed ? (
        <button
          className="chat-image-missing"
          data-tip="Try again"
          onClick={() => {
            fail(false);
            setAttempt(attempt + 1);
          }}
        >
          <TriangleAlert />
          {kind === "audio" ? "Audio unavailable" : "Video unavailable"}
        </button>
      ) : (
        <Player
          controls
          preload={named === undefined ? "none" : "metadata"}
          src={url}
          aria-label={name}
          onError={() => fail(true)}
          ref={endDownload}
        />
      )}
      <small>{children}</small>
    </span>
  );
}
