import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import type { RunInput } from "./index";

export async function prepareInput(input: RunInput, binary: string, args: string[]) {
  const images = input.images ?? [];
  if (
    !Array.isArray(images) ||
    images.length > 4 ||
    images.some(
      (url) =>
        typeof url !== "string" ||
        url.length > 3000000 ||
        !/^data:image\/(jpeg|png|gif|webp);base64,[A-Za-z0-9+/]+={0,2}$/.test(url),
    )
  )
    throw Error("Invalid image attachment");
  if (input.provider === "claude" && (input.ask || images.length)) {
    const content: unknown[] = images.map((url) => ({
      type: "image",
      source: { type: "base64", media_type: url.slice(5, url.indexOf(";")), data: url.split(",")[1] },
    }));
    content.push({ type: "text", text: input.prompt });
    args.push("--input-format", "stream-json");
    return { prompt: JSON.stringify({ type: "user", message: { role: "user", content } }) + "\n" };
  }
  if (!images.length) return { prompt: input.prompt };
  if (/\.(cmd|bat)$/i.test(binary)) throw Error("Images require a native Codex executable.");
  const dir = await mkdtemp(join(tmpdir(), "wcb-images-"));
  const clean = () => rm(dir, { recursive: true, force: true });
  try {
    for (const [index, url] of images.entries()) {
      const path = join(dir, index + "." + url.slice(11, url.indexOf(";")));
      await writeFile(path, Buffer.from(url.split(",")[1], "base64"), { mode: 0o600 });
      args.splice(args.indexOf("--json") + 1, 0, "--image", path);
    }
    return { prompt: input.prompt, clean };
  } catch (error) {
    await clean();
    throw error;
  }
}
