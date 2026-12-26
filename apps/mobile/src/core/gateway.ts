import * as Context from "effect/Context";
import * as Data from "effect/Data";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import type { Events, Net, Request } from "./net";

export class NetworkError extends Data.TaggedError("NetworkError")<{
  message: string;
  cause?: unknown;
}> {}

export const networkError = (cause: unknown) =>
  cause instanceof NetworkError
    ? cause
    : new NetworkError({
        cause,
        message: cause instanceof Error ? cause.message : "The connection was cut.",
      });

export const readJson = <A>(text: string) =>
  Effect.try({ try: () => JSON.parse(text) as A, catch: networkError });

/** The timeout includes the body. Interrupting a read releases the underlying fetch or relay. */
export const timed = <A, E, R>(work: Effect.Effect<A, E, R>, patience = 15_000) =>
  work.pipe(
    Effect.timeoutOrElse({
      duration: patience,
      orElse: () => Effect.fail(new NetworkError({ message: "The connection timed out." })),
    }),
  );

function makeGateway(net: Net) {
  const request = Effect.fn("Gateway.request")(function* (input: Omit<Request, "signal">) {
    // A fetch can resolve long before the body ends. Keep the signal alive for the entire scope.
    const stop = yield* Effect.acquireRelease(
      Effect.sync(() => new AbortController()),
      (controller) => Effect.sync(() => controller.abort()),
    );
    const answer = yield* Effect.tryPromise({
      try: () => net.request({ ...input, signal: stop.signal }),
      catch: networkError,
    });
    return {
      status: answer.status,
      text: Effect.tryPromise({ try: () => answer.text(), catch: networkError }),
      lines: Stream.suspend(() => Stream.fromAsyncIterable(answer.lines(), networkError)),
    };
  });

  const listen = (path: string, protocols: string[], events: Events) =>
    Effect.acquireRelease(
      Effect.try({ try: () => net.listen(path, protocols, events), catch: networkError }),
      (socket) => Effect.sync(() => socket.close()),
    );

  return { request, listen };
}

export class Gateway extends Context.Service<Gateway, ReturnType<typeof makeGateway>>()(
  "@w-code/mobile/Gateway",
) {}

export const gatewayLayer = (net: Net) => Layer.succeed(Gateway, makeGateway(net));
