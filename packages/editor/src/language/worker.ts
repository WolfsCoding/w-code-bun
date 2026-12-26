import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as ManagedRuntime from "effect/ManagedRuntime";
import * as Semaphore from "effect/Semaphore";

export const workers = () => typeof Worker !== "undefined" && typeof DecompressionStream !== "undefined";

export class WorkerFailure extends Error {
  readonly _tag = "WorkerFailure";
  constructor(cause?: unknown) {
    super("Language asset unavailable", { cause });
  }
}
const failed = (cause: unknown) => new WorkerFailure(cause);

/** The blob URL is needed only during worker construction. */
export function scriptWorker(bytes: BlobPart, name: string) {
  return Effect.acquireUseRelease(
    Effect.try({
      try: () => URL.createObjectURL(new Blob([bytes], { type: "text/javascript" })),
      catch: failed,
    }),
    (url) => Effect.try({ try: () => new Worker(url, { name }), catch: failed }),
    (url) => Effect.sync(() => URL.revokeObjectURL(url)),
  );
}

export const loadWorker = Effect.fn("Editor.loadWorker")(function* (asset: string, name: string) {
  const response = yield* Effect.tryPromise({
    try: (signal) => fetch(asset, { mode: "same-origin", redirect: "error", signal }),
    catch: failed,
  });
  const body = response.body;
  if (!response.ok || !body) return yield* Effect.fail(new WorkerFailure());
  const bytes = yield* Effect.tryPromise({
    try: (signal) =>
      new Response(body.pipeThrough(new DecompressionStream("gzip"), { signal })).arrayBuffer(),
    catch: failed,
  });
  return yield* scriptWorker(bytes, name);
});
export const startWorker = (asset: string, name: string) => Effect.runPromise(loadWorker(asset, name));

type Message = { id: number };
type Reply = Message & { result?: unknown };
class LanguageWorker extends Context.Service<LanguageWorker, Worker>()(
  "@w-code/editor/LanguageWorker",
) {}

type Options = {
  /** TypeScript consumes buffer deltas in order. Other workers receive whole documents. */
  serial?: boolean;
  timeout?: number;
  idle?: number;
  reset?: () => void;
};

/** A failed build, worker error or timeout retires that generation, including queued requests. */
export function languageClient(load: Effect.Effect<Worker, WorkerFailure>, options: Options = {}) {
  let session: ManagedRuntime.ManagedRuntime<LanguageWorker, WorkerFailure> | undefined;
  let cancelIdle: (() => void) | undefined;
  let sequence = 0;
  function stop() {
    const current = session;
    session = undefined;
    cancelIdle?.();
    cancelIdle = undefined;
    options.reset?.();
    void current?.dispose();
  }
  function start() {
    const layer = Layer.effect(
      LanguageWorker,
      Effect.acquireRelease(
        load.pipe(
          Effect.map((worker) => {
            worker.onerror = () => {
              if (session === current) stop();
            };
            return worker;
          }),
        ),
        (worker) =>
          Effect.sync(() => {
            worker.onerror = null;
            worker.terminate();
          }),
        { interruptible: true },
      ),
    );
    const current = ManagedRuntime.make(layer);
    return current;
  }
  const lock = Semaphore.makeUnsafe(1);
  function ask<A>(
    build: (id: number) => Message | undefined,
    signal: AbortSignal,
  ): Promise<A | undefined> {
    if (signal.aborted) return Promise.resolve(undefined);
    const current = (session ??= start());
    if (options.idle) {
      cancelIdle?.();
      cancelIdle = Effect.runCallback(Effect.sleep(options.idle).pipe(Effect.map(stop)));
    }
    const request = Effect.gen(function* () {
      const worker = yield* LanguageWorker;
      if (signal.aborted || session !== current) return;
      const message = build(++sequence);
      if (!message) return;
      const reply = Effect.callback<A | undefined, WorkerFailure>((resume) => {
        function receive({ data }: MessageEvent<Reply>) {
          if (data.id !== message!.id) return;
          remove();
          resume(Effect.succeed(data.result as A | undefined));
        }
        const remove = () => worker.removeEventListener("message", receive);
        worker.addEventListener("message", receive);
        try {
          worker.postMessage(message);
        } catch (error) {
          remove();
          resume(Effect.fail(failed(error)));
        }
        return Effect.sync(remove);
      });
      return yield* options.timeout ? Effect.timeout(reply, options.timeout) : reply;
    });
    // Once a delta has been sent, wait for its acknowledgement before sending the next one.
    // Cancelled tasks waiting for the permit skip build(), leaving the delta cache untouched.
    const work = options.serial ? lock.withPermit(request) : request;
    return current.runPromiseExit(work, options.serial ? undefined : { signal }).then((exit) => {
      if (Exit.isSuccess(exit)) return signal.aborted ? undefined : exit.value;
      if (session === current && !Exit.hasInterrupts(exit)) stop();
      return undefined;
    });
  }
  return { ask, stop };
}
