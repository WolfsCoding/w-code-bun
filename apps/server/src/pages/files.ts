import { open, realpath, stat } from "node:fs/promises";
import { Context, Data, Effect, Layer } from "effect";

export class PageError extends Data.TaggedError("PageError")<{
  message: string;
  cause?: unknown;
}> {}

export const pageFailure = (cause: unknown) =>
  new PageError({ message: cause instanceof Error ? cause.message : String(cause), cause });

export const read = <A>(work: () => Promise<A>) => Effect.tryPromise({ try: work, catch: pageFailure });

type ImageHandle = {
  stat: () => Promise<{ size: number }>;
  readFile: () => Promise<Buffer>;
  close: () => Promise<void>;
};

export class PageFiles extends Context.Service<
  PageFiles,
  {
    canonical: (path: string) => Effect.Effect<string, PageError>;
    size: (path: string) => Effect.Effect<number, PageError>;
    text: (path: string) => Effect.Effect<string, PageError>;
    open: (path: string) => Effect.Effect<ImageHandle, PageError>;
  }
>()("w-code/PageFiles") {}

export const nativeFiles = PageFiles.of({
  canonical: (path) => read(() => realpath(path)),
  size: (path) => read(() => stat(path)).pipe(Effect.map((info) => info.size)),
  text: (path) => read(() => Bun.file(path).text()),
  open: (path) => read(() => open(path)),
});
export const PageFilesLive = Layer.succeed(PageFiles, nativeFiles);
