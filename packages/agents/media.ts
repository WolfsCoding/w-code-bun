import { readFileSync } from "node:fs";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { basename, isAbsolute, join } from "node:path";
import { tmpdir } from "node:os";
import { attachLimits, fitClaude } from "../protocol/attachments";
import type { RunInput } from "./index";

const isUrl = (image: string) => image.startsWith("data:");
/** An image is a data URL or the full path of a file. */
function checkImages(images: string[]) {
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
function readImage(image: string) {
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

export async function prepareInput(input: RunInput, binary: string, args: string[]) {
  const images = input.images ?? [];
  checkImages(images);
  if (input.provider === "claude" && (input.ask || images.length)) {
    args.push("--input-format", "stream-json", ...(input.ask ? ["--replay-user-messages"] : []));
    return { prompt: claudeMessage(input.prompt, images) };
  }
  const attach = (path: string) => args.splice(args.indexOf("--json") + 1, 0, "--image", path);
  // A shim runs through cmd.exe, which must not see file names. The prompt names the files too.
  const shim = /\.(cmd|bat)$/i.test(binary);
  const urls = images.filter(isUrl);
  if (!shim) images.filter((image) => !isUrl(image)).forEach(attach);
  if (!urls.length) return { prompt: input.prompt };
  if (shim) throw Error("Images require a native Codex executable.");
  const dir = await mkdtemp(join(tmpdir(), "wcb-images-"));
  const clean = () => rm(dir, { recursive: true, force: true });
  try {
    for (const [index, url] of urls.entries()) {
      const path = join(dir, index + "." + url.slice(11, url.indexOf(";")));
      await writeFile(path, Buffer.from(url.split(",")[1], "base64"), { mode: 0o600 });
      attach(path);
    }
    return { prompt: input.prompt, clean };
  } catch (error) {
    await clean();
    throw error;
  }
}
