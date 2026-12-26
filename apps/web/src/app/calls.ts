import { kinds, readFrame, type CallFrame } from "@w-code/contracts/calls";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { untilLost } from "./connection";

type Waiting = {
  status: (status: number) => void;
  part: (data: Uint8Array<ArrayBuffer>) => void;
  end: () => void;
  fail: (error: Error) => void;
};

/** Multiplexed calls share the handshake, but never share a subscriber's cancellation. */
export function makeSocketCalls(open: () => WebSocket) {
  let last = 0;
  let current: ReturnType<typeof connect> | undefined;
  function connect() {
    const ws = open();
    const waiting = new Map<number, Waiting>();
    const ready = Deferred.makeUnsafe<WebSocket | undefined>();
    const connection = untilLost();
    function close() {
      connection.stop();
      connection.signal.removeEventListener("abort", close);
      if (current?.ready === ready) current = undefined;
      ws.onclose = ws.onmessage = null;
      Deferred.doneUnsafe(ready, Effect.succeed(undefined));
      for (const call of waiting.values()) call.fail(Error("The socket closed."));
      ws.close();
    }
    connection.signal.addEventListener("abort", close);
    ws.binaryType = "arraybuffer";
    ws.onmessage = ({ data }: MessageEvent<ArrayBuffer>) => {
      const frame = readFrame(data);
      const call = waiting.get(frame.id);
      if (frame.kind === kinds.ready) Deferred.doneUnsafe(ready, Effect.succeed(ws));
      else if (frame.kind === kinds.status) call?.status(Number(new TextDecoder().decode(frame.data)));
      else if (frame.kind === kinds.part) call?.part(frame.data);
      else if (frame.kind === kinds.end) call?.end();
      else call?.fail(Error("The answer broke off."));
    };
    ws.onclose = close;
    return { ready, waiting, close };
  }

  const call = Effect.fn("WebSocket.call")(function* (name: string, body: string, signal?: AbortSignal) {
    const session = yield* Effect.try(() => (current ??= connect()));
    const ws = yield* Deferred.await(session.ready);
    // Fallback to HTTP is safe only before the request was sent.
    if (!ws || session !== current) return;
    if (signal?.aborted) return yield* Effect.fail(signal.reason as Error);
    const id = ++last;
    const { waiting } = session;
    return yield* Effect.callback<Response, Error>((resume) => {
      let parts!: ReadableStreamDefaultController<Uint8Array<ArrayBuffer>>;
      let answered = false;
      function over() {
        signal?.removeEventListener("abort", abort);
        return waiting.delete(id);
      }
      const stop = () => {
        if (over() && ws.readyState === WebSocket.OPEN)
          ws.send(JSON.stringify({ id } satisfies CallFrame));
      };
      function abort() {
        stop();
        if (!answered) resume(Effect.fail(signal!.reason));
        parts.error(signal!.reason);
      }
      const stream = new ReadableStream<Uint8Array<ArrayBuffer>>({
        start: (controller) => void (parts = controller),
        cancel: stop,
      });
      const fail = (error: Error) => {
        over();
        if (!answered) resume(Effect.fail(error));
        parts.error(error);
      };
      waiting.set(id, {
        status(status) {
          answered = true;
          resume(Effect.succeed(new Response(stream, { status })));
        },
        part: (data) => parts.enqueue(data),
        end() {
          if (!answered) return fail(Error("Missing response status."));
          over();
          parts.close();
        },
        fail,
      });
      signal?.addEventListener("abort", abort, { once: true });
      try {
        ws.send(`{"id":${id},"call":${JSON.stringify(name)},"args":${body}}`);
      } catch {
        fail(Error("The socket closed."));
      }
      // Once headers arrive the returned body owns the call via ReadableStream.cancel.
      return Effect.sync(stop);
    });
  });
  return { call, close: () => current?.close() };
}

export function socketCalls(open: () => WebSocket) {
  const socket = makeSocketCalls(open);
  return (name: string, body: string, signal?: AbortSignal) =>
    Effect.runPromise(socket.call(name, body, signal), { signal });
}
