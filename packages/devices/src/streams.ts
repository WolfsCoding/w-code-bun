import { Context, Effect, Exit, Layer, Scope, Semaphore } from "effect";
import { videoChunks, type DeviceAction } from ".";
import type { Driver } from "./run";
import { deviceIO, DeviceStreamError, inDeviceScope, streamError } from "./session";

type Lookup = (id: string) => Driver;
export class DeviceStreams extends Context.Service<
  DeviceStreams,
  {
    video: (id: string) => Effect.Effect<ReadableStream<Uint8Array>, DeviceStreamError>;
    act: (id: string, action: DeviceAction) => Effect.Effect<unknown, DeviceStreamError>;
    screenshot: (id: string) => Effect.Effect<Buffer, DeviceStreamError>;
  }
>()("w-code/DeviceStreams") {}

/** A response owns its subscription until the reader cancels, the driver ends or the host closes. */
export const makeDeviceStreams = (owner: Scope.Scope, lookup: Lookup) => {
  const driver = (id: string) => Effect.try({ try: () => lookup(id), catch: streamError });
  const gates = new Map<string, Semaphore.Semaphore>();
  const owned = inDeviceScope(owner);
  const act = Effect.fn("DeviceStreams.act")(function* (id: string, action: DeviceAction) {
    // Two fingers on one screen would mix their gestures up.
    let gate = gates.get(id);
    if (!gate) gates.set(id, (gate = yield* Semaphore.make(1)));
    // Cancel queued inputs on shutdown, but join a command that the driver already received.
    return yield* driver(id).pipe(
      Effect.flatMap((device) => deviceIO(() => device.act(action)).pipe(Effect.uninterruptible)),
      gate.withPermit,
    );
  }, owned);
  const screenshot = Effect.fn("DeviceStreams.screenshot")(function* (id: string) {
    const device = yield* driver(id);
    return yield* deviceIO(() => device.screenshot()).pipe(Effect.uninterruptible);
  }, owned);
  const video = Effect.fn("DeviceStreams.video")(function* (id: string) {
    const { watch } = yield* driver(id);
    if (!watch) return yield* new DeviceStreamError({ message: "This device has no live video." });
    const scope = yield* Scope.fork(owner);
    let stream!: ReadableStreamDefaultController<Uint8Array>;
    let over = false;
    const close = () => Scope.close(scope, Exit.void);
    const body = new ReadableStream<Uint8Array>(
      {
        start: (controller) => void (stream = controller),
        cancel() {
          over = true;
          return Effect.runPromise(close());
        },
      },
      new ByteLengthQueuingStrategy({ highWaterMark: 8 * 1024 * 1024 }),
    );
    yield* Scope.addFinalizer(
      scope,
      Effect.sync(() => {
        if (!over) stream.close();
        over = true;
      }),
    );
    const ended = () => {
      Effect.runFork(close());
    };
    yield* Effect.acquireRelease(
      deviceIO(() =>
        watch({
          chunk(kind, data) {
            if (over) return;
            if (stream.desiredSize! < 0) return ended();
            // Big-endian payload length, one byte of kind, then the original video bytes.
            const part = new Uint8Array(5 + data.length);
            new DataView(part.buffer).setUint32(0, data.length);
            part[4] = videoChunks[kind];
            part.set(data, 5);
            stream.enqueue(part);
          },
          ended,
        }),
      ),
      (leave) => Effect.sync(leave),
    ).pipe(Scope.provide(scope), Effect.onError(close));
    return body;
  }, owned);
  return DeviceStreams.of({ act, screenshot, video });
};

export const deviceStreamsLayer = (lookup: Lookup) =>
  Layer.effect(
    DeviceStreams,
    Effect.map(Effect.scope, (scope) => makeDeviceStreams(scope, lookup)),
  );
