import * as Cause from "effect/Cause";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Pull from "effect/Pull";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import { NetworkError, networkError } from "./gateway";
import { linesOf, type Net, type Request } from "./net";
import { join, connectTunnel, type Tunnel } from "./tunnel";

/*
 * HTTP/1.1 and WebSocket inside the sealed connection, where the phone's own network code cannot
 * go. Only what the gateway answers with: one request a connection, or a socket.
 */
const utf8 = new TextEncoder();
const HEAD_LIMIT = 64 * 1024;
const MESSAGE_LIMIT = 16 * 1024 * 1024;
// The gateway takes any address written as numbers for its own.
const HOST = "127.0.0.1";

function head(line: string, headers: Record<string, string>) {
  // A line break in a value would start a header of its own.
  for (const text of [line, ...Object.values(headers)])
    if (/[\r\n]/.test(text)) throw Error("Invalid request");
  const lines = Object.entries(headers).map(([name, value]) => name + ": " + value);
  return utf8.encode([line, "Host: " + HOST, ...lines, "", ""].join("\r\n"));
}

const cut = () => Effect.fail(new NetworkError({ message: "The connection was cut." }));

/** Hands out a stream's bytes by line and by count. */
function reader(stream: Tunnel) {
  let held: Uint8Array = new Uint8Array();
  const more = Effect.gen(function* () {
    const value = yield* Pull.catchDone(stream.read, () => Effect.succeed(undefined));
    if (!value) return false;
    held = held.length ? join(held, value) : value;
    return true;
  });
  const take = (count: number) => {
    const part = held.subarray(0, count);
    held = held.subarray(count);
    return part;
  };
  const line = Effect.gen(function* () {
    for (;;) {
      const end = held.indexOf(10);
      if (end >= 0) return new TextDecoder().decode(take(end + 1)).trimEnd();
      if (held.length > HEAD_LIMIT || !(yield* more)) return yield* cut();
    }
  });
  const headers = Effect.gen(function* () {
    const status = Number(/^HTTP\/1\.1 (\d{3})/.exec(yield* line)?.[1]);
    if (!status) return yield* cut();
    const headers = new Map<string, string>();
    for (let next = yield* line; next; next = yield* line) {
      const colon = next.indexOf(":");
      headers.set(next.slice(0, colon).toLowerCase(), next.slice(colon + 1).trim());
    }
    return { status, headers };
  });
  const exactly = (count: number) =>
    Effect.gen(function* () {
      while (held.length < count) if (!(yield* more)) return yield* cut();
      return take(count);
    });
  function body(headers: Map<string, string>) {
    const chunked = headers.get("transfer-encoding")?.toLowerCase() === "chunked";
    let left = chunked ? 0 : Number(headers.get("content-length") ?? Infinity);
    let needsDelimiter = false;
    return Stream.fromEffectRepeat(
      Effect.gen(function* () {
        if (chunked && !left) {
          if (needsDelimiter) yield* line;
          needsDelimiter = true;
          left = parseInt(yield* line, 16);
          if (!(left >= 0)) return yield* cut();
        }
        if (!left) return yield* Cause.done();
        if (!held.length && !(yield* more)) {
          if (left === Infinity) return yield* Cause.done();
          return yield* cut();
        }
        const part = take(Math.min(left, held.length));
        left -= part.length;
        return part;
      }),
    );
  }
  return { headers, exactly, body };
}
/** A frame from the phone to the computer. Only a client's frames are masked. */
function frame(opcode: number, content: Uint8Array) {
  const mask = crypto.getRandomValues(new Uint8Array(4));
  const body = content.map((byte, i) => byte ^ mask[i & 3]);
  const { length } = body;
  const head = new DataView(new ArrayBuffer(length < 126 ? 2 : length < 65536 ? 4 : 10));
  head.setUint8(0, 0x80 | opcode);
  head.setUint8(1, 0x80 | (length < 126 ? length : length < 65536 ? 126 : 127));
  if (head.byteLength === 4) head.setUint16(2, length);
  if (head.byteLength === 10) head.setUint32(6, length);
  return join(new Uint8Array(head.buffer), mask, body);
}

export function overRelay(relay: string, key: string, Socket: typeof WebSocket): Net {
  const connect = connectTunnel(relay, key, Socket);
  return {
    request({ path, method = "POST", headers, body = "", signal }: Request) {
      // The public adapter hands the body to its caller. Transfer ownership of this scope with it.
      const scope = Scope.makeUnsafe();
      const close = Scope.close(scope, Exit.void);
      const abort = () => {
        Effect.runFork(close);
      };
      const request = Effect.gen(function* () {
        if (signal?.aborted) return yield* Effect.fail(new NetworkError({ message: "Cancelled" }));
        const stream = yield* connect;
        const content = typeof body === "string" ? utf8.encode(body) : body;
        const length = { ...headers, "Content-Length": String(content.length), Connection: "close" };
        yield* Effect.try({
          try: () => {
            stream.write(head(`${method} ${path} HTTP/1.1`, length));
            if (content.length) stream.write(content);
          },
          catch: networkError,
        });
        const from = reader(stream);
        const answer = yield* from.headers;
        signal?.addEventListener("abort", abort);
        yield* Effect.addFinalizer(() => Effect.sync(() => signal?.removeEventListener("abort", abort)));
        const chunks = from.body(answer.headers).pipe(Stream.ensuring(close));
        return {
          status: answer.status,
          lines: () => linesOf(Stream.toAsyncIterable(chunks)),
          text: () =>
            Effect.runPromise(
              Stream.runCollect(chunks).pipe(
                Effect.map((parts) => new TextDecoder().decode(join(...parts))),
              ),
            ),
        };
      });
      return Effect.runPromise(
        request.pipe(
          Scope.provide(scope),
          Effect.onError(() => close),
        ),
        { signal },
      );
    },
    listen(path, protocols, events) {
      let stream: Tunnel | undefined;
      let over = false;
      function finish(code: number, reason = "") {
        if (over) return;
        over = true;
        events.close(code, reason);
      }
      const listen = Effect.gen(function* () {
        const tunnel = yield* connect;
        stream = tunnel;
        yield* Effect.try({
          try: () => {
            const nonce = btoa(String.fromCharCode(...crypto.getRandomValues(new Uint8Array(16))));
            tunnel.write(
              head(`GET ${path} HTTP/1.1`, {
                Upgrade: "websocket",
                Connection: "Upgrade",
                "Sec-WebSocket-Version": "13",
                "Sec-WebSocket-Key": nonce,
                "Sec-WebSocket-Protocol": protocols.join(", "),
              }),
            );
          },
          catch: networkError,
        });
        const from = reader(tunnel);
        if ((yield* from.headers).status !== 101) return finish(1006);
        if (over) return;
        events.open();
        let kind = 0;
        let parts: Uint8Array[] = [];
        while (!over) {
          const [first, second] = yield* from.exactly(2);
          let length = second & 127;
          if (length > 125)
            length = (yield* from.exactly(length === 126 ? 2 : 8)).reduce(
              (value, byte) => value * 256 + byte,
              0,
            );
          if (length > MESSAGE_LIMIT)
            return yield* Effect.fail(new NetworkError({ message: "Too large" }));
          const content = yield* from.exactly(length);
          const opcode = first & 15;
          if (over) return;
          if (opcode === 9)
            yield* Effect.try({ try: () => tunnel.write(frame(10, content)), catch: networkError });
          else if (opcode === 8)
            return length < 2
              ? finish(1005)
              : finish((content[0] << 8) | content[1], new TextDecoder().decode(content.subarray(2)));
          else if (opcode < 3) {
            if (opcode) [kind, parts] = [opcode, []];
            parts.push(content);
            if (!(first & 0x80)) continue;
            const whole = parts.length === 1 ? content : join(...parts);
            parts = [];
            events.message(kind === 1 ? new TextDecoder().decode(whole) : whole);
          }
        }
      });
      const fiber = Effect.runFork(
        listen.pipe(
          Effect.scoped,
          Effect.catch(() => Effect.sync(() => finish(1006))),
        ),
      );
      return {
        send(text) {
          try {
            if (!over) stream?.write(frame(1, utf8.encode(text)));
          } catch {
            fiber.interruptUnsafe();
            finish(1006);
          }
        },
        close() {
          over = true;
          fiber.interruptUnsafe();
        },
      };
    },
  };
}
