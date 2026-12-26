import { Context, Effect, Exit, Layer, Scope } from "effect";
import { pageFailure, read } from "./files";
import { statSync } from "node:fs";
import { basename } from "node:path";
import type { PreviewFile } from "@w-code/contracts";

// The types a page needs to show a file or a web page needs to load one. Any other file is bytes.
const types: Record<string, string> = {
  aac: "audio/aac",
  apng: "image/apng",
  avif: "image/avif",
  bmp: "image/bmp",
  css: "text/css; charset=utf-8",
  flac: "audio/flac",
  gif: "image/gif",
  htm: "text/html",
  html: "text/html",
  ico: "image/x-icon",
  jpeg: "image/jpeg",
  jpg: "image/jpeg",
  js: "text/javascript; charset=utf-8",
  json: "application/json",
  m4a: "audio/mp4",
  m4v: "video/mp4",
  mjs: "text/javascript; charset=utf-8",
  mov: "video/quicktime",
  mp3: "audio/mpeg",
  mp4: "video/mp4",
  oga: "audio/ogg",
  ogg: "audio/ogg",
  ogv: "video/ogg",
  opus: "audio/ogg",
  otf: "font/otf",
  pdf: "application/pdf",
  png: "image/png",
  svg: "image/svg+xml",
  ttf: "font/ttf",
  wasm: "application/wasm",
  wav: "audio/wav",
  webm: "video/webm",
  webp: "image/webp",
  woff: "font/woff",
  woff2: "font/woff2",
};
const extension = (path: string) => /\.([^./\\]+)$/.exec(path)?.[1].toLowerCase() ?? "";

/** The bytes a request asks for, or nothing when the file has none of them. */
function byteRange(header: string | null, size: number) {
  const [, first, last] = /^bytes=(\d*)-(\d*)$/.exec(header ?? "") ?? [];
  if (!first && !last) return { start: 0, end: size, partial: false };
  const start = first ? Number(first) : Math.max(0, size - Number(last));
  const end = first && last ? Math.min(size, Number(last) + 1) : size;
  return start < end ? { start, end, partial: true } : undefined;
}

/**
 * Serves workspace files to previews from an origin of its own. A file is untrusted, so a page or
 * drawing in one must not share the workbench's origin, which holds the session token. Each
 * workspace has a secret address. Only `workbench` may frame the files or read them in a script.
 * `find` checks that a workspace is still open and returns the full path of one of its files, and
 * `findOutside` does the same for a file elsewhere that a reply in the workspace names.
 */
const makePreviews = Effect.fn("WorkspacePreviews.make")(function* (
  workbench: () => string,
  find: (root: string, path: string) => string,
  findOutside: (root: string, file: string) => string,
) {
  /** What each secret address serves: a workspace, or one file and nothing next to it. */
  const places = new Map<string, { root: string; outside?: string }>();
  const locate = ({ root, outside }: { root: string; outside?: string }, path: string) => {
    if (outside === undefined) return find(root, path);
    if (path !== basename(outside)) throw Error("Only this file is served.");
    return findOutside(root, outside);
  };
  const listen = () =>
    Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch(req, server) {
        const { pathname } = new URL(req.url);
        const refuse = (status: number) => new Response(null, { status });
        if (req.headers.get("host") !== "127.0.0.1:" + server.port) return refuse(403);
        if (req.method !== "GET") return refuse(405);
        const [, key, encoded] = /^\/([\w-]+)\/(.+)$/.exec(pathname) ?? [];
        const place = places.get(key);
        if (!place) return refuse(404);
        return Effect.runPromise(
          Effect.gen(function* () {
            const { file, size } = yield* Effect.try({
              try: () => {
                const file = locate(place, decodeURIComponent(encoded));
                return { file, size: statSync(file).size };
              },
              catch: pageFailure,
            });
            const type = types[extension(file)] ?? "application/octet-stream";
            // The browser would read a page that does not name its encoding in the one of the system.
            const unnamed =
              type === "text/html" &&
              !/charset/i.test(yield* read(() => Bun.file(file).slice(0, 1024).text()));
            const headers: Record<string, string> = {
              "Accept-Ranges": "bytes",
              "Access-Control-Allow-Origin": workbench(),
              "Cache-Control": "no-store",
              "Content-Security-Policy": policy(type, `${origin}/${key}/`),
              "Content-Type": type + (unnamed ? "; charset=utf-8" : ""),
              // The address is a secret, so it never leaves with a request to another server.
              "Referrer-Policy": "no-referrer",
              "X-Content-Type-Options": "nosniff",
            };
            const range = byteRange(req.headers.get("range"), size);
            if (!range)
              return new Response(null, {
                status: 416,
                headers: { "Content-Range": `bytes */${size}` },
              });
            const { start, end, partial } = range;
            if (partial) headers["Content-Range"] = `bytes ${start}-${end - 1}/${size}`;
            return new Response(Bun.file(file).slice(start, end, type), {
              status: partial ? 206 : 200,
              headers,
            });
          }).pipe(Effect.catchCause(() => Effect.succeed(refuse(404)))),
        );
      },
    });
  const server = yield* Effect.acquireRelease(
    Effect.try({ try: listen, catch: pageFailure }),
    (server) => Effect.promise(() => server.stop(true)),
  );
  const origin = "http://127.0.0.1:" + server.port;
  function policy(type: string, base: string) {
    const framed = "; frame-ancestors " + workbench();
    // The browser's own PDF viewer does not start under a sandbox. A PDF cannot script the page.
    if (type === "application/pdf") return framed.slice(2);
    if (type !== "text/html")
      return "sandbox; default-src 'none'; style-src 'unsafe-inline'; img-src data:" + framed;
    // Without `allow-same-origin` the page has an origin nobody shares and no storage. It loads
    // files of its workspace and from the web, and nothing else on this computer.
    return `sandbox allow-scripts; default-src ${base} https: data: blob: 'unsafe-inline' 'unsafe-eval'; form-action 'none'; base-uri ${base}${framed}`;
  }
  const serve = Effect.fn("WorkspacePreviews.serve")(function* (
    root: string,
    path: string,
    outside?: string,
  ) {
    const { size, mtimeMs } = yield* Effect.try({
      try: () => statSync(locate({ root, outside }, path)),
      catch: pageFailure,
    });
    let key = [...places].find(([, at]) => at.root === root && at.outside === outside)?.[0];
    if (!key) places.set((key = crypto.randomUUID()), { root, outside });
    const version = `${Math.round(mtimeMs)}-${size}`;
    const address = path.split("/").map(encodeURIComponent).join("/");
    return { url: `${origin}/${key}/${address}?v=${version}`, size } satisfies PreviewFile;
  });
  return {
    origin,
    file: (root: string, path: string) => serve(root, path),
    /** One file outside the workspace, at an address of its own. */
    outside: (root: string, file: string) => serve(root, basename(file), file),
  };
});

export class WorkspacePreviews extends Context.Service<
  WorkspacePreviews,
  Effect.Success<ReturnType<typeof makePreviews>>
>()("w-code/WorkspacePreviews") {}
export const previewLayer = (...options: Parameters<typeof makePreviews>) =>
  Layer.effect(WorkspacePreviews, makePreviews(...options));

export function previewServer(...options: Parameters<typeof makePreviews>) {
  const scope = Scope.makeUnsafe();
  const previews = Effect.runSync(makePreviews(...options).pipe(Scope.provide(scope)));
  return {
    origin: previews.origin,
    file: (root: string, path: string) => Effect.runSync(previews.file(root, path)),
    outside: (root: string, file: string) => Effect.runSync(previews.outside(root, file)),
    close: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
