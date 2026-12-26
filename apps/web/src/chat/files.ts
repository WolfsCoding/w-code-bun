import { useSyncExternalStore } from "react";
import { providerNames } from "@w-code/agents/providers";
import type { Attachment, Provider } from "@w-code/contracts";
import { attachLimits, fitClaude } from "@w-code/contracts/attachments";
import { runtime } from "../app/api";
import {
  copyingFor,
  redrawPicture,
  storePicture,
  subscribeCopying,
  transferFiles,
} from "./fileTransfers";

export { inlineText, joinCopying } from "./fileTransfers";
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

export function redrawn(attachment: Attachment, picture: File): Promise<Attachment> {
  return runtime.runPromise(redrawPicture(attachment, picture));
}
export function copyPicture(attachment: Attachment): Promise<Attachment> {
  return runtime.runPromise(storePicture(attachment));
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

/** Transfers continue while another thread is open. */
export const useCopying = (thread: string) =>
  useSyncExternalStore(subscribeCopying, () => copyingFor(thread));

export function attachFiles(thread: string, picked: File[], current: Attachment[], resize: boolean) {
  return runtime.runPromise(transferFiles(thread, picked, current, resize));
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
