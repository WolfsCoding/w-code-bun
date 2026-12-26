import { readFileSync } from "node:fs";
import { basename, isAbsolute } from "node:path";
import { attachLimits, fitClaude } from "@w-code/contracts/attachments";

export const isUrl = (image: string) => image.startsWith("data:");
/** An image is a data URL or the full path of a file. */
export function checkImages(images: string[]) {
  if (
    !Array.isArray(images) ||
    images.length > attachLimits.count ||
    images.some(
      (image) =>
        typeof image !== "string" ||
        (isUrl(image)
          ? image.length > 14000000 ||
            !/^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(image)
          : !isAbsolute(image)),
    )
  )
    throw Error("Invalid image attachment");
}

/** The type by content, since a file's name can say another one and the API refuses that. */
function imageType(bytes: Buffer) {
  const start = bytes.toString("latin1", 0, 12);
  if (start.startsWith("\x89PNG")) return "image/png";
  if (start.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (start.startsWith("GIF8")) return "image/gif";
  if (start.startsWith("RIFF") && start.endsWith("WEBP")) return "image/webp";
}
export function readImage(image: string) {
  if (isUrl(image)) {
    const data = image.slice(image.indexOf(",") + 1);
    return { type: image.slice(5, image.indexOf(";")), data, size: Buffer.byteLength(data, "base64") };
  }
  let bytes;
  try {
    bytes = readFileSync(image);
  } catch {
    throw Error(`The attached image ${basename(image)} is gone. Attach it again.`);
  }
  return { type: imageType(bytes), data: bytes.toString("base64"), size: bytes.length };
}

/**
 * One line of Claude's stream-json input. With `steer`, a running turn takes the message in
 * between two steps instead of after its end, and Claude echoes it under that uuid.
 */
export function claudeMessage(prompt: string, images: string[] = [], steer?: string) {
  checkImages(images);
  const read = images.map(readImage).filter(({ type }) => type);
  const fits = fitClaude(read.map(({ size }) => size));
  const content: unknown[] = read
    .filter((_, i) => fits[i])
    .map(({ type, data }) => ({ type: "image", source: { type: "base64", media_type: type, data } }));
  content.push({ type: "text", text: prompt });
  const message = { type: "user", message: { role: "user", content } };
  return JSON.stringify(steer ? { ...message, priority: "next", uuid: steer } : message) + "\n";
}
