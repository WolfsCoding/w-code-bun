import { Effect } from "effect";
import { nativeFiles, pageFailure, PageError, PageFiles, read } from "./files";
import { isAbsolute, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";

const limit = 10 * 1024 * 1024;

export const inside = (root: string, path: string) => {
  const rel = relative(root, path);
  return rel !== ".." && !rel.startsWith(".." + sep) && !isAbsolute(rel);
};

/** The type of an image by its first bytes, as a name can say anything. */
export function sniffImage(bytes: Buffer): string | undefined {
  const text = bytes.toString("latin1", 0, 1024);
  if (text.startsWith("\x89PNG\r\n\x1a\n")) return "image/png";
  if (text.startsWith("\xff\xd8\xff")) return "image/jpeg";
  if (/^GIF8[79]a/.test(text)) return "image/gif";
  if (/^RIFF[^]{4}WEBP/.test(text)) return "image/webp";
  if (/^[^]{4}ftypavi[fs]/.test(text)) return "image/avif";
  if (text.startsWith("\0\0\x01\0")) return "image/x-icon";
  if (/^(?:\xef\xbb\xbf)?\s*(?:<\?xml[^>]*>|<!--[^]*?-->|<!DOCTYPE[^>]*>|\s)*<svg[\s>]/i.test(text))
    return "image/svg+xml";
}

/**
 * An image file an agent's reply names, as a data URL. The path is relative to `root`, absolute
 * or a file URL. Without `anywhere` it has to be in `root`, links followed.
 */
export const readImage = Effect.fn("PageFiles.readImage")(function* (
  root: string,
  path: unknown,
  anywhere: boolean,
) {
  if (typeof path !== "string" || !path || path.includes("\0"))
    return yield* new PageError({ message: "Invalid path" });
  const file = yield* Effect.try({
    try: () => resolve(root, /^file:/i.test(path) ? fileURLToPath(path) : path),
    catch: pageFailure,
  });
  // Windows signs in to a server named in a path, so the text of a reply must not reach one.
  if (/^[\\/]{2}/.test(file) && !inside(root, file))
    return yield* new PageError({ message: "Network paths are not opened." });
  const files = yield* PageFiles;
  if (!anywhere && !inside(root, yield* files.canonical(file)))
    return yield* new PageError({ message: "This file is not in the project." });
  const handle = yield* Effect.acquireRelease(files.open(file), (file) =>
    read(() => file.close()).pipe(Effect.orDie),
  );
  const { size } = yield* read(() => handle.stat());
  if (size > limit) return yield* new PageError({ message: "This image is larger than 10 MB." });
  const bytes = yield* read(() => handle.readFile());
  const type = sniffImage(bytes);
  if (!type) return yield* new PageError({ message: "This file is not an image." });
  return `data:${type};base64,${bytes.toString("base64")}`;
}, Effect.scoped);

export function replyImage(root: string, path: unknown, anywhere: boolean) {
  return Effect.runPromise(
    readImage(root, path, anywhere).pipe(Effect.provideService(PageFiles, nativeFiles)),
  );
}
