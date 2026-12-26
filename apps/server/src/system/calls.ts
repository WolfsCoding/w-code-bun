import { Cause, Deferred, Effect, Exit, FiberMap, Option, Schema, Scope } from "effect";
import type { ServerWebSocket } from "bun";
import { kinds, packFrame, type CallFrame, type Kind } from "@w-code/contracts/calls";

/** How much of an answer goes out at once, and how much may wait for a slow page. */
const PART = 256 * 1024;
const FULL = 1024 * 1024;

// An invalid frame must never alias the id of another call when encoded as a uint32.
const decodeFrame = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      id: Schema.Int.check(Schema.isBetween({ minimum: 0, maximum: 0xffffffff })),
      call: Schema.optionalKey(Schema.String),
      args: Schema.optionalKey(Schema.Unknown),
    }),
  ),
);

/** Answers the calls a page makes over one socket. */
export function pageCalls(
  ws: Pick<ServerWebSocket<unknown>, "send" | "getBufferedAmount">,
  answer: (method: string, args: unknown) => Promise<Response>,
) {
  const scope = Scope.makeUnsafe();
  const open = Effect.runSync(Scope.provide(FiberMap.make<number>(), scope));
  const run = Effect.runSync(FiberMap.runtime(open)());
  let closed = false;
  let room = Deferred.makeUnsafe<void>();
  const send = (id: number, kind: Kind, data?: Uint8Array) =>
    void (closed || ws.send(packFrame(id, kind, data)));

  // Each socket owns its response readers. Cancelling one releases the subscriber,
  // even when it is blocked on backpressure or its response has yet to arrive.
  const deliver = Effect.fn("PageCalls.deliver")(function* (id: number, method: string, args: unknown) {
    const response = yield* Effect.tryPromise((signal) =>
      answer(method, args).then((response) => {
        if (signal.aborted) void response.body?.cancel().catch(() => {});
        return response;
      }),
    );
    const reader = (response.body as ReadableStream<Uint8Array> | null)?.getReader();
    if (reader)
      yield* Effect.addFinalizer((exit) =>
        Exit.isFailure(exit)
          ? Effect.tryPromise(() => reader.cancel()).pipe(Effect.ignore)
          : Effect.void,
      );
    send(id, kinds.status, Buffer.from(String(response.status)));
    while (reader) {
      const { done, value } = yield* Effect.tryPromise(() => reader.read());
      if (done) break;
      for (let at = 0; at < value.length; at += PART) {
        while (!closed && ws.getBufferedAmount() > FULL) yield* Deferred.await(room);
        send(id, kinds.part, value.subarray(at, at + PART));
      }
    }
    send(id, kinds.end);
  }, Effect.scoped);
  send(0, kinds.ready);
  return {
    message(text: string) {
      if (closed) return;
      const decoded = decodeFrame(text);
      if (Option.isNone(decoded)) return;
      const { id, call, args }: CallFrame = decoded.value;
      if (call === undefined) {
        Effect.runFork(FiberMap.remove(open, id));
        return;
      }
      run(
        id,
        deliver(id, call, args).pipe(
          Effect.catchCause((cause) =>
            Effect.sync(() => {
              if (!Cause.hasInterruptsOnly(cause)) send(id, kinds.broken);
            }),
          ),
        ),
        { onlyIfMissing: true },
      );
    },
    drain() {
      const waiting = room;
      room = Deferred.makeUnsafe();
      Deferred.doneUnsafe(waiting, Effect.void);
    },
    close() {
      closed = true;
      Effect.runFork(Scope.close(scope, Exit.void));
    },
  };
}
