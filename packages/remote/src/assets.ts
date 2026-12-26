import { promisify } from "node:util";
import { gzip } from "node:zlib";

const pack = promisify(gzip);

/**
 * Sends a file of the workbench over the network. The browser keeps it and asks each time whether
 * it changed. The tag comes from the contents, since two builds can agree in size and time.
 */
export async function sendAsset(request: Request, path: string, headers: Record<string, string>) {
  const file = Bun.file(path);
  // Bun answers a player that asks for a part of a sound.
  if (request.headers.has("range")) return new Response(file, { headers });
  const bytes = await file.bytes();
  const tag = `W/"${Bun.hash(bytes).toString(36)}"`;
  const kept = { ...headers, "Cache-Control": "no-cache", ETag: tag, Vary: "Accept-Encoding" };
  if (request.headers.get("if-none-match") === tag)
    return new Response(null, { status: 304, headers: kept });
  const typed = { ...kept, "Content-Type": file.type };
  if (
    !/\.(?:js|css|html|svg|json)$/.test(path) ||
    !/\bgzip\b/.test(request.headers.get("accept-encoding") ?? "")
  )
    return new Response(bytes, { headers: typed });
  return new Response(await pack(bytes), { headers: { ...typed, "Content-Encoding": "gzip" } });
}
