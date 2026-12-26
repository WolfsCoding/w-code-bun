import { useSyncExternalStore } from "react";
import { providerNames } from "@w-code/agents/providers";
import type { Attachment, Provider } from "@w-code/contracts";
import { attachLimits, fitClaude } from "@w-code/contracts/attachments";
import { copyToHost } from "../app/api";
import { convertedName, openPicture, pictureType, sentType } from "./pictureFormats";

/** Shorter text goes into the message itself, up to a total. The rest is a file the agent reads. */
export const inlineText = 32 * 1024;
const inlineTotal = 120000;
/** Characters in the text of one message. */
export const messageLimit = 120000;

/** The name for a pasted text that is too long for the message. */
export function pastedName(files: { name: string }[]) {
  const names = new Set(files.map(({ name }) => name));
  let number = 1;
  const name = () => "pasted-text" + (number > 1 ? "-" + number : "") + ".txt";
  while (names.has(name())) number++;
  return name();
}

export function checkAttachments(files: Attachment[]) {
  if (files.length > attachLimits.count)
    throw Error(`Attach up to ${attachLimits.count} files to one message.`);
  // A SnapShot has no copy on the host, so the draft itself holds the whole picture.
  if (files.reduce((size, f) => size + (f.file ? 0 : (f.image?.length ?? 0)), 0) > 6000000)
    throw Error("SnapShots in one message exceed 6 MB.");
  return files;
}

async function draw(image: ImageBitmap, edge: number, type: string) {
  const scale = Math.min(1, edge / Math.max(image.width, image.height));
  const size = (length: number) => Math.max(1, Math.round(length * scale));
  const canvas = new OffscreenCanvas(size(image.width), size(image.height));
  canvas.getContext("2d")!.drawImage(image, 0, 0, canvas.width, canvas.height);
  return canvas.convertToBlob({ type, quality: 0.9 });
}
const dataUrl = (blob: Blob) =>
  new Promise<string>((resolve, reject) => {
    const reader = new FileReader();
    reader.onload = () => resolve(String(reader.result));
    reader.onerror = () => reject(reader.error);
    reader.readAsDataURL(blob);
  });
/** What a provider can see, with a preview. Nothing for other files and for what will not open. */
async function readImage(file: File, resize: boolean) {
  const type = sentType(file);
  const image = type && (await openPicture(file));
  if (!image) return;
  try {
    const converted = type !== pictureType(file);
    // A canvas would drop the animation of a GIF.
    const large = resize && type !== "image/gif" && Math.max(image.width, image.height) > 2000;
    const name = converted ? convertedName(file.name, type) : file.name;
    const sent =
      converted || large
        ? new File([await draw(image, resize ? 2000 : Infinity, type)], name, { type })
        : file;
    if (sent.size > attachLimits.image) return;
    return { sent, preview: await dataUrl(await draw(image, 160, "image/webp")) };
  } finally {
    image.close();
  }
}
/** The attachment with another picture, of which the host gets a copy. */
async function withPicture(attachment: Attachment, picture: File, resize: boolean) {
  const image = await readImage(picture, resize);
  if (!image) return;
  const file = await copyToHost(image.sent, () => {});
  return { ...attachment, image: image.preview, file, size: image.sent.size };
}
/** Puts a drawn picture in the place of the one it was drawn on. */
export async function redrawn(attachment: Attachment, picture: File): Promise<Attachment> {
  const name = attachment.name.replace(/\.gif$/i, ".png");
  // A drawing can make a file too large for the providers that was not before.
  const changed =
    (await withPicture({ ...attachment, name }, picture, false)) ??
    (await withPicture({ ...attachment, name }, picture, true));
  if (!changed) throw Error("The drawing is too large.");
  return changed;
}
/**
 * Puts a picture made in the app on the host like an attached one, so what is saved with the thread
 * stays small. Without a copy the attachment holds the whole picture itself.
 */
export async function copyPicture(attachment: Attachment): Promise<Attachment> {
  const [, type, data] = /^data:image\/(\w+);base64,(.+)$/.exec(attachment.image ?? "") ?? [];
  if (!data) return attachment;
  try {
    const bytes = Uint8Array.from(atob(data), (letter) => letter.charCodeAt(0));
    const name = attachment.name.replace(/\.(png|jpe?g|webp)$/i, "") + "." + type;
    const picture = new File([bytes], name, { type: "image/" + type });
    return (await withPicture(attachment, picture, false)) ?? attachment;
  } catch {
    return attachment;
  }
}
async function readText(file: File) {
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(await file.arrayBuffer());
    return text.includes("\0") ? undefined : text;
  } catch {}
}

/** The files of a drop, and the name of the first folder in it. */
export function droppedFiles({ items }: DataTransfer) {
  const files: File[] = [];
  let folder: string | undefined;
  for (const item of items) {
    const entry = item.webkitGetAsEntry();
    const file = item.getAsFile();
    if (entry?.isDirectory) folder ??= entry.name;
    else if (file) files.push(file);
  }
  return { files, folder };
}

type Copying = { files: File[]; copied: number };
const copying = new Map<string, Copying>();
const listeners = new Set<() => void>();
function progress(thread: string, state?: Copying) {
  if (state) copying.set(thread, state);
  else copying.delete(thread);
  for (const listener of listeners) listener();
}
/** What is being attached to a thread. It goes on while another thread is open. */
export const useCopying = (thread: string) =>
  useSyncExternalStore(
    (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
    () => copying.get(thread),
  );

/** Adds files to the ones being attached to a thread. False when there are none. */
export function joinCopying(thread: string, files: File[]) {
  const state = copying.get(thread);
  if (!state) return false;
  // The loop in attachFiles goes on to what is added here.
  state.files.push(...files);
  progress(thread, { ...state });
  return true;
}

/**
 * Turns files into attachments of a thread, copying to the host what does not go into the message.
 * A file that fails does not keep the others from being attached.
 */
export async function attachFiles(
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
  progress(thread, { files, copied });
  const copy = (file: File) =>
    copyToHost(file, (bytes) => {
      copied += bytes;
      progress(thread, { files, copied });
    });
  try {
    for (const file of files) {
      const { name, size } = file;
      try {
        if (size > attachLimits.file) throw Error("Attach files up to 2 GB each.");
        const image = await readImage(file, resize);
        if (image && image.sent.size <= imageRoom) {
          const { sent, preview } = image;
          imageRoom -= sent.size;
          added.push({ name: sent.name, image: preview, file: await copy(sent), size: sent.size });
          continue;
        }
        const text = size <= Math.min(inlineText, room) ? await readText(file) : undefined;
        if (text === undefined) added.push({ name, file: await copy(file), size });
        else {
          room -= text.length;
          added.push({ name, text });
        }
      } catch (error) {
        failed.push(name + ": " + (error instanceof Error ? error.message : String(error)));
      }
    }
  } finally {
    progress(thread);
  }
  return { added, failed };
}

const list = (names: string[]) =>
  names.length > 3
    ? names.slice(0, 2).join(", ") + ` and ${names.length - 2} more`
    : names.join(", ").replace(/, ([^,]*)$/, " and $1");
const paths = (names: string[]) => (names.length > 1 ? "paths" : "path") + " of " + list(names);
/** Says which files the provider cannot take in itself. It opens those by their path. */
export function pathNote(files: Attachment[], provider: Provider) {
  const agent = provider === "claude" ? "Claude" : providerNames[provider];
  const others = files.filter((item) => item.file && !item.image).map((item) => item.name);
  const images = files.filter((item) => item.image);
  const fits = provider === "claude" ? fitClaude(images.map((item) => item.size ?? 0)) : [];
  const left = images.filter((_, i) => fits[i] === false).map((item) => item.name);
  return [
    others.length &&
      `${agent} gets the ${paths(others)} and opens ${others.length > 1 ? "them" : "it"} with its tools.`,
    left.length && `Claude takes about 21 MB of images in one message, so it gets the ${paths(left)}.`,
  ]
    .filter(Boolean)
    .join(" ");
}
