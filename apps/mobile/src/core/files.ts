import type { Attachment, FollowUp, Message } from "../../../../packages/protocol";
import { attachLimits } from "../../../../packages/protocol/attachments";
import { attachmentLabel, attachmentPrompt } from "../../../workbench/chat/attachments";
import type { Session } from "./session";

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

// As in apps/workbench/chat/files.ts, which needs a browser: short text goes into the message.
const inlineText = 32 * 1024;
const inlineTotal = 120_000;
const PART = 2 * 1024 * 1024;

async function readText(file: Picked) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.read(0, file.size));
    return text.includes("\0") ? undefined : text;
  } catch {}
}

/** Copies what goes into no message to the computer. One that fails does not keep the others back. */
export async function attachFiles(
  session: Pick<Session, "upload">,
  picked: Picked[],
  current: Attachment[],
  progress: (part: number) => void = () => {},
) {
  const added: Attachment[] = [];
  const failed: string[] = [];
  const total = picked.reduce((sum, { size }) => sum + size, 0) || 1;
  let done = 0;
  let room = inlineTotal - current.reduce((sum, { text }) => sum + (text?.length ?? 0), 0);
  let imageRoom =
    attachLimits.images - current.reduce((sum, { image, size = 0 }) => sum + (image ? size : 0), 0);
  for (const file of picked) {
    const { name, size } = file;
    try {
      if (current.length + added.length >= attachLimits.count)
        throw Error(`Attach up to ${attachLimits.count} files to one message.`);
      if (size > attachLimits.file) throw Error("Attach files up to 2 GB each.");
      const image = size <= Math.min(attachLimits.image, imageRoom) ? file.image : undefined;
      const text = !file.image && size <= Math.min(inlineText, room) ? await readText(file) : undefined;
      if (text !== undefined) {
        room -= text.length;
        added.push({ name, text });
        continue;
      }
      const path = await session.upload(file, PART, (sent) => progress((done + sent) / total));
      if (image) imageRoom -= size;
      added.push({ name, ...(image ? { image } : {}), file: path, size });
    } catch (error) {
      failed.push(name + ": " + (error instanceof Error ? error.message : String(error)));
    } finally {
      done += size;
      progress(done / total);
    }
  }
  return { added, failed };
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
