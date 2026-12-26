import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import type { Attachment } from "@w-code/contracts";
import { attachLimits } from "@w-code/contracts/attachments";
import { uploadFile } from "../app/transport";
import { convertedName, openPicture, pictureType, sentType } from "./pictureFormats";

export const inlineText = 32 * 1024;
const inlineTotal = 120000;
class AttachmentError extends Error {
  readonly _tag = "AttachmentError";
}
const failed = (cause: unknown) =>
  new AttachmentError(cause instanceof Error ? cause.message : String(cause), { cause });

function draw(image: ImageBitmap, edge: number, type: string) {
  return Effect.tryPromise({
    try: () => {
      const scale = Math.min(1, edge / Math.max(image.width, image.height));
      const size = (length: number) => Math.max(1, Math.round(length * scale));
      const canvas = new OffscreenCanvas(size(image.width), size(image.height));
      canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
      return canvas.convertToBlob({ type, quality: 0.9 });
    },
    catch: failed,
  });
}
function dataUrl(blob: Blob) {
  return Effect.callback<string, AttachmentError>((resume) => {
    try {
      const reader = new FileReader();
      reader.onload = () => resume(Effect.succeed(String(reader.result)));
      reader.onerror = () => resume(Effect.fail(failed(reader.error)));
      reader.readAsDataURL(blob);
      return Effect.sync(() => reader.abort());
    } catch (error) {
      resume(Effect.fail(failed(error)));
    }
  });
}

/** Decode once per attempt. Closing the bitmap also covers preview and conversion failures. */
function readImage(file: File, resize: boolean) {
  const type = sentType(file);
  if (!type) return Effect.succeed(undefined);
  return Effect.acquireUseRelease(
    Effect.tryPromise({ try: () => openPicture(file), catch: failed }),
    (image) =>
      Effect.gen(function* () {
        if (!image) return;
        const converted = type !== pictureType(file);
        // A canvas would drop the animation of a GIF.
        const large = resize && type !== "image/gif" && Math.max(image.width, image.height) > 2000;
        const name = converted ? convertedName(file.name, type) : file.name;
        let sent = file;
        if (converted || large) {
          const blob = yield* draw(image, resize ? 2000 : Infinity, type);
          sent = new File([blob], name, { type });
        }
        if (sent.size > attachLimits.image) return;
        const preview = yield* draw(image, 160, "image/webp").pipe(Effect.flatMap(dataUrl));
        return { sent, preview };
      }),
    (image) => Effect.sync(() => image?.close()),
  );
}

const withPicture = Effect.fn("Attachments.picture")(function* (
  attachment: Attachment,
  picture: File,
  resize: boolean,
) {
  const image = yield* readImage(picture, resize);
  if (!image) return;
  const file = yield* uploadFile(image.sent, () => {});
  return { ...attachment, image: image.preview, file, size: image.sent.size };
});

export const redrawPicture = Effect.fn("Attachments.redraw")(function* (
  attachment: Attachment,
  picture: File,
) {
  const name = attachment.name.replace(/\.gif$/i, ".png");
  const next = { ...attachment, name };
  const full = yield* withPicture(next, picture, false);
  if (full) return full;
  const smaller = yield* withPicture(next, picture, true);
  if (!smaller) return yield* Effect.fail(new AttachmentError("The drawing is too large."));
  return smaller;
});

/** A failed upload keeps the original data URL in the attachment. */
export function storePicture(attachment: Attachment) {
  return Effect.gen(function* () {
    const [, type, data] = /^data:image\/(\w+);base64,(.+)$/.exec(attachment.image ?? "") ?? [];
    if (!data) return attachment;
    const picture = yield* Effect.try({
      try: () => {
        const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
        const name = attachment.name.replace(/\.(png|jpe?g|webp)$/i, "") + "." + type;
        return new File([bytes], name, { type: "image/" + type });
      },
      catch: failed,
    });
    return (yield* withPicture(attachment, picture, false)) ?? attachment;
  }).pipe(Effect.orElseSucceed(() => attachment));
}

const readText = (file: File) =>
  Effect.tryPromise(() => file.arrayBuffer()).pipe(
    Effect.flatMap((bytes) => Effect.try(() => new TextDecoder("utf-8", { fatal: true }).decode(bytes))),
    Effect.map((text) => (text.includes("\0") ? undefined : text)),
    Effect.orElseSucceed(() => undefined),
  );

type Copying = { files: File[]; copied: number };
const copying = new Map<string, Copying>();
const listeners = new Set<() => void>();
function progress(thread: string, state?: Copying) {
  if (state) copying.set(thread, state);
  else copying.delete(thread);
  for (const listener of listeners) listener();
}

export const copyingFor = (thread: string) => copying.get(thread);
export function subscribeCopying(listener: () => void) {
  listeners.add(listener);
  return () => void listeners.delete(listener);
}

/** Adds files to the ones being attached to a thread. False when there are none. */
export function joinCopying(thread: string, files: File[]) {
  const state = copying.get(thread);
  if (!state) return false;
  // The loop in attachFiles goes on to what is added here.
  state.files.push(...files);
  progress(thread, { ...state });
  return true;
}

/** Keep the mutable list open to joinCopying while a batch is running. */
export const transferFiles = Effect.fn("Attachments.transfer")(function* (
  thread: string,
  picked: File[],
  current: Attachment[],
  resize: boolean,
) {
  const added: Attachment[] = [];
  const failed: string[] = [];
  const files = [...picked];
  let copied = 0;
  let room = inlineTotal - current.reduce((sum, file) => sum + (file.text?.length ?? 0), 0);
  let imageRoom =
    attachLimits.images - current.reduce((sum, file) => sum + (file.image ? (file.size ?? 0) : 0), 0);
  const copy = (file: File) =>
    uploadFile(file, (bytes) => {
      copied += bytes;
      progress(thread, { files, copied });
    });
  const attach = Effect.fn("Attachments.attach")(function* (file: File) {
    const { name, size } = file;
    if (size > attachLimits.file)
      return yield* Effect.fail(new AttachmentError("Attach files up to 2 GB each."));
    const image = yield* readImage(file, resize);
    if (image && image.sent.size <= imageRoom) {
      const { sent, preview } = image;
      const path = yield* copy(sent);
      imageRoom -= sent.size;
      return { name: sent.name, image: preview, file: path, size: sent.size };
    }
    if (size <= Math.min(inlineText, room)) {
      const text = yield* readText(file);
      if (text !== undefined) {
        room -= text.length;
        return { name, text };
      }
    }
    return { name, file: yield* copy(file), size };
  });
  return yield* Effect.acquireUseRelease(
    Effect.sync(() => progress(thread, { files, copied })),
    () =>
      Effect.gen(function* () {
        for (const file of files) {
          const result = yield* Effect.result(attach(file));
          if (Result.isSuccess(result)) added.push(result.success);
          else failed.push(file.name + ": " + result.failure.message);
        }
        return { added, failed };
      }),
    () => Effect.sync(() => progress(thread)),
  );
});
