import { createContext, use, useEffect, useState, type ReactNode } from "react";
import { ChevronLeft, ChevronRight, ExternalLink, ImageOff, X } from "lucide-react";
import { imageType } from "../../../../packages/protocol/project";
import { Modal } from "../../ui/dialogs";
import { useWorkspace } from "../../app/workspace";
import { grown } from "./grown";

type Shown = { src: string; alt: string };
export type Gallery = { images: Shown[]; index: number };
/** Opens the images of a reply in the larger view. Null where an image already is in a link. */
export const GalleryContext = createContext<((gallery: Gallery) => void) | null>(null);

/** Finds the address that shows an image its site keeps behind a sign-in. */
export const SignedContext = createContext<((src: string) => Promise<string>) | null>(null);

const isRemote = (src: string) => /^https?:\/\//i.test(src);

/** The file an image names, undecoded when it is a file URL. */
function localPath(src: string) {
  if (/^file:/i.test(src)) return src;
  try {
    return decodeURIComponent(src);
  } catch {
    return src;
  }
}

export const showsImage = (src: string) =>
  isRemote(src) || /^data:image\//i.test(src) || !!imageType(localPath(src));

/** Remote images load straight from their address, as in T3 Code, without a referrer. */
export function ReplyImage({ src, alt }: Shown) {
  const { call } = useWorkspace();
  const open = use(GalleryContext);
  const signed = use(SignedContext);
  const local = !isRemote(src) && !/^data:/i.test(src);
  const [url, setUrl] = useState(local ? undefined : src);
  const [failed, setFailed] = useState(false);
  const [attempt, setAttempt] = useState(0);
  useEffect(() => {
    if (!local) return;
    let live = true;
    call("replyImage", localPath(src)).then(
      (data) => live && setUrl(data),
      () => live && setFailed(true),
    );
    return () => {
      live = false;
    };
  }, [call, local, src, attempt]);
  const name = alt || "Image";
  if (failed && !open) return alt || "Image unavailable";
  if (failed)
    return (
      <button
        className="chat-image-missing"
        data-tip="Try again"
        onClick={() => {
          setFailed(false);
          setUrl(local ? undefined : src);
          setAttempt(attempt + 1);
        }}
      >
        <ImageOff />
        Image unavailable{alt && " · " + alt}
      </button>
    );
  if (!url) return <span className="chat-image-loading" role="img" aria-label={name} />;
  const image = (
    <img
      key={attempt}
      src={url}
      alt={alt}
      loading="lazy"
      decoding="async"
      referrerPolicy="no-referrer"
      onLoad={(e) => grown(e.currentTarget)}
      onError={() => {
        if (signed && url === src) signed(src).then(setUrl, () => setFailed(true));
        else setFailed(true);
      }}
    />
  );
  if (!open) return image;
  return (
    <button
      className="chat-image"
      aria-label={"View " + name}
      onClick={(e) => {
        const all = Array.from(
          e.currentTarget
            .closest(".chat-markdown")!
            .querySelectorAll<HTMLImageElement>(".chat-image img"),
        );
        open({
          images: all.map((image) => ({ src: image.src, alt: image.alt })),
          index: all.indexOf(e.currentTarget.querySelector("img")!),
        });
      }}
    >
      {image}
    </button>
  );
}

/** A dialog that gives its content the whole window. Clicking the content shows it at full size. */
export function Viewer({
  title,
  tools,
  children,
  zoom = true,
  dismissable,
  closeLabel = "Close",
  close,
}: {
  title: string;
  tools?: ReactNode;
  children: ReactNode;
  close: () => void;
  zoom?: boolean;
  /** Whether a click outside closes it. */
  dismissable?: boolean;
  closeLabel?: string;
}) {
  const [full, setFull] = useState(false);
  return (
    <Modal label={title} className="chat-viewer" {...{ close, dismissable }}>
      <header className="row">
        <span className="fill clip">{title}</span>
        {tools}
        <button data-tip aria-label={closeLabel} onClick={close}>
          <X />
        </button>
      </header>
      {zoom ? (
        <button
          data-initial-focus
          className={full ? "scroll full" : "scroll"}
          aria-label={full ? "Fit to window" : "Actual size"}
          onClick={() => setFull(!full)}
        >
          {children}
        </button>
      ) : (
        <div className="chat-viewer-file">{children}</div>
      )}
    </Modal>
  );
}

export function ImageViewer({ images, index: start, close }: Gallery & { close: () => void }) {
  const [index, setIndex] = useState(start);
  const { src, alt } = images[index];
  const move = (by: number) => setIndex((index + by + images.length) % images.length);
  return (
    <div
      className="chat-viewer-keys"
      onKeyDown={(e) => {
        if (images.length < 2 || (e.key !== "ArrowLeft" && e.key !== "ArrowRight")) return;
        e.preventDefault();
        move(e.key === "ArrowLeft" ? -1 : 1);
      }}
    >
      <Viewer
        title={alt || "Image"}
        close={close}
        tools={
          <>
            {images.length > 1 && (
              <>
                <small>
                  {index + 1} / {images.length}
                </small>
                <button data-tip aria-label="Previous image" onClick={() => move(-1)}>
                  <ChevronLeft />
                </button>
                <button data-tip aria-label="Next image" onClick={() => move(1)}>
                  <ChevronRight />
                </button>
              </>
            )}
            {isRemote(src) && (
              <a
                data-tip
                aria-label="Open in browser"
                target="_blank"
                rel="noopener noreferrer"
                href={src}
              >
                <ExternalLink />
              </a>
            )}
          </>
        }
      >
        <img key={src} src={src} alt={alt} referrerPolicy="no-referrer" />
      </Viewer>
    </div>
  );
}
