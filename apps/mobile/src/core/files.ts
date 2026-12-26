import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import type { Attachment, FollowUp, Message } from "@w-code/contracts";
import { attachLimits } from "@w-code/contracts/attachments";
import { attachmentLabel, attachmentPrompt } from "@w-code/web/chat/attachments";

/** A file the user picked on the phone. */
export type Picked = {
  name: string;
  size: number;
  /** A small preview, as a data URL, of a picture a provider can see. */
  image?: string;
  read: (offset: number, length: number) => Promise<Uint8Array<ArrayBuffer>>;
};
/** Where files come from. Each one answers with nothing when the user cancels. */
export type FilePicker = {
  /** With `resize`, a side of a photo gets at most 2000 pixels, as in the workbench. */
  photos: (resize: boolean) => Promise<Picked[]>;
  camera: (resize: boolean) => Promise<Picked[]>;
  files: () => Promise<Picked[]>;
};

// As in apps/web/src/chat/files.ts, which needs a browser: short text goes into the message.
const inlineText = 32 * 1024;
const inlineTotal = 120_000;
const PART = 2 * 1024 * 1024;

export class AttachmentError extends Data.TaggedError("AttachmentError")<{
  message: string;
  cause?: unknown;
}> {}
export const attachmentError = (cause: unknown) =>
  new AttachmentError({ cause, message: cause instanceof Error ? cause.message : String(cause) });
const refused = (message: string) => Effect.fail(new AttachmentError({ message }));
const read = (file: Picked, offset: number, length: number) =>
  Effect.tryPromise({ try: () => file.read(offset, length), catch: attachmentError });

/** Unreadable or binary content falls back to copying the file unchanged. */
const readText = (file: Picked) =>
  read(file, 0, file.size).pipe(
    Effect.flatMap((bytes) =>
      Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: attachmentError,
      }),
    ),
    Effect.map((text) => (text.includes("\0") ? undefined : text)),
    Effect.orElseSucceed(() => undefined),
  );

type UploadArgs = [file: Picked, part: number, progress: (sent: number) => void];
export class FileUploads extends Context.Service<
  FileUploads,
  {
    upload: (...args: UploadArgs) => Effect.Effect<string, AttachmentError>;
  }
>()("@w-code/mobile/FileUploads") {}

/** One id per file. Each offset is acknowledged before the next part is read. */
export function makeUploads<E>(
  write: (query: string, bytes: Uint8Array<ArrayBuffer>) => Effect.Effect<string, E>,
) {
  const upload = Effect.fn("FileUploads.upload")(function* (
    file: Picked,
    part: number,
    progress: (sent: number) => void,
  ) {
    const id = crypto.randomUUID();
    const name = yield* Effect.try({ try: () => encodeURIComponent(file.name), catch: attachmentError });
    let path = "";
    let offset = 0;
    do {
      const bytes = yield* read(file, offset, part);
      if (!bytes.length && offset < file.size) return yield* refused("This file could not be read.");
      const query = `upload=${id}&name=${name}&offset=${offset}`;
      path = yield* write(query, bytes).pipe(Effect.mapError(attachmentError));
      offset += bytes.length;
      progress(offset);
    } while (offset < file.size);
    return path;
  });
  return FileUploads.of({ upload });
}

/** A batch runs in the owning session, including reads of files that never need an upload. */
export type AttachmentTarget = {
  upload: (...args: UploadArgs) => Promise<string>;
  runFiles?: <A, E>(work: Effect.Effect<A, E, FileUploads>, signal?: AbortSignal) => Promise<A>;
};
export function runFiles<A, E>(
  target: AttachmentTarget,
  work: Effect.Effect<A, E, FileUploads>,
  signal?: AbortSignal,
) {
  if (signal?.aborted) return Effect.runPromise(Effect.interrupt);
  if (target.runFiles) return target.runFiles(work, signal);
  // Keep the original upload-only adapter usable for standalone callers.
  return Effect.runPromise(
    work.pipe(
      Effect.provideService(FileUploads, {
        upload: (file, part, progress) =>
          Effect.tryPromise({
            try: (cancel) =>
              target.upload(file, part, (sent) => {
                if (!cancel.aborted) progress(sent);
              }),
            catch: attachmentError,
          }),
      }),
    ),
    { signal },
  );
}

/** Only successful files spend the draft's remaining budget. Interruption stops the whole batch. */
export const attachFilesEffect = Effect.fn("FileUploads.attachFiles")(function* (
  picked: Picked[],
  current: Attachment[],
  progress: (part: number) => void = () => {},
) {
  const uploads = yield* FileUploads;
  const added: Attachment[] = [];
  const failed: string[] = [];
  const total = picked.reduce((sum, { size }) => sum + size, 0) || 1;
  let done = 0;
  let room = inlineTotal - current.reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
  let imageRoom =
    attachLimits.images - current.reduce((sum, { image, size = 0 }) => sum + (image ? size : 0), 0);
  const attach = Effect.fn("FileUploads.attach")(function* (file: Picked) {
    const { name, size } = file;
    if (current.length + added.length >= attachLimits.count)
      return yield* refused(`Attach up to ${attachLimits.count} files to one message.`);
    if (size > attachLimits.file) return yield* refused("Attach files up to 2 GB each.");
    const image = size <= Math.min(attachLimits.image, imageRoom) ? file.image : undefined;
    const text = !file.image && size <= Math.min(inlineText, room) ? yield* readText(file) : undefined;
    if (text !== undefined) {
      room -= text.length;
      return { name, text };
    }
    const path = yield* uploads.upload(file, PART, (sent) => progress((done + sent) / total));
    if (image) imageRoom -= size;
    return { name, ...(image ? { image } : {}), file: path, size };
  });
  for (const file of picked) {
    yield* attach(file).pipe(
      Effect.match({
        onSuccess: (attachment) => added.push(attachment),
        onFailure: (error) => failed.push(file.name + ": " + error.message),
      }),
    );
    done += file.size;
    progress(done / total);
  }
  return { added, failed };
});

export function attachFiles(
  session: AttachmentTarget,
  picked: Picked[],
  current: Attachment[],
  progress?: (part: number) => void,
  signal?: AbortSignal,
) {
  return runFiles(session, attachFilesEffect(picked, current, progress), signal);
}

/** T3 Code's text for a message that holds only files. */
const filesOnly =
  "[User attached one or more files without additional text. Respond using the conversation context and the attached files.]";
const names = (files: Attachment[]) => files.map(({ name }) => name).join(", ");
/** The message as the user sent it. Every one has a text, which the names stand for. */
export const messageOf = (text: string, files: Attachment[]): FollowUp => ({
  id: crypto.randomUUID(),
  text: text.trim() || names(files),
  ...(files.length ? { attachments: files } : {}),
});
/** The text of a message, unless it only names its files. */
export const ownText = (text: string, files: Attachment[]) => (text === names(files) ? "" : text);

/** The message as the provider reads it. */
export const promptOf = ({ text, attachments = [] }: FollowUp) =>
  [ownText(text, attachments) || filesOnly, ...attachments.map(attachmentPrompt)]
    .filter(Boolean)
    .join("\n\n");
export const imagesOf = ({ attachments = [] }: FollowUp) =>
  attachments.flatMap(({ image, file }) => (image ? [file ?? image] : []));

/*
 * How a sent message keeps its files. The previews go into `attachments`, which the workbench reads
 * once it shows sent files. The names in `files` are what it lists until then.
 */
type WithFiles = { attachments?: Attachment[] };
export const kept = (files: Attachment[] = []): Partial<Message> & WithFiles =>
  files.length ? { files: files.map(attachmentLabel), attachments: files } : {};
export const sentFiles = (message: Message & WithFiles): Attachment[] =>
  message.attachments ?? message.files?.map((name) => ({ name })) ?? [];
/** The message after more files were sent into its turn. */
export const withMore = (message: Message, files: Attachment[]): Message => ({
  ...message,
  ...kept([...sentFiles(message), ...files]),
});
