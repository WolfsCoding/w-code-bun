import * as Cause from "effect/Cause";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Queue from "effect/Queue";
import * as Scope from "effect/Scope";
import * as Streams from "effect/Stream";
import { NetworkError, networkError } from "./gateway";
import { gcm } from "@noble/ciphers/aes.js";
import { x25519 } from "@noble/curves/ed25519.js";
import { hkdf } from "@noble/hashes/hkdf.js";
import { sha256 } from "@noble/hashes/sha2.js";

/*
 * The client's end of the sealed connection in packages/remote/src/tunnel.ts, whose WebSocket the relay
 * passes on. Phones have no node:crypto, so this one uses the noble libraries. See "What crosses a
 * relay" in docs/architecture.md for the format.
 */
/** One connection to the computer's gateway, as TCP would give it. */
export type Stream = {
  write: (bytes: Uint8Array) => void;
  /** What the computer sends. It throws when the connection was cut rather than ended. */
  read: () => AsyncGenerator<Uint8Array>;
  close: () => void;
};
const Frame = { hello: 0, data: 1, credit: 2, end: 3 } as const;
const CHUNK = 32 * 1024;
const WINDOW = 512 * 1024;
const PATIENCE = 15_000;
const utf8 = new TextEncoder();

export function bytesOfKey(text: string) {
  const letters = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
  const bytes = new Uint8Array(32);
  let bits = 0;
  let held = 0;
  let at = 0;
  for (const letter of text) {
    const value = letters.indexOf(letter);
    if (value < 0) throw Error("Broken key");
    held = (held << 6) | value;
    bits += 6;
    if (bits >= 8) bytes[at++] = (held >> (bits -= 8)) & 255;
    held &= (1 << bits) - 1;
  }
  if (at !== 32) throw Error("Broken key");
  return bytes;
}
export function join(...parts: Uint8Array[]) {
  const all = new Uint8Array(parts.reduce((sum, part) => sum + part.length, 0));
  let at = 0;
  for (const part of parts) {
    all.set(part, at);
    at += part.length;
  }
  return all;
}
/** Every frame of one direction has its own nonce: how many went before it. */
function counted(key: Uint8Array) {
  let count = 0;
  return () => {
    const nonce = new Uint8Array(12);
    if (count >= 2 ** 32) throw Error("Too many frames");
    new DataView(nonce.buffer).setUint32(8, count++);
    return gcm(key, nonce);
  };
}
function keysOf(own: Uint8Array, client: Uint8Array, host: Uint8Array, once: Uint8Array) {
  const shared = join(x25519.getSharedSecret(own, host), x25519.getSharedSecret(own, once));
  const salt = sha256(join(utf8.encode("w-code relay 1"), host, client, once));
  const both = hkdf(sha256, shared, salt, utf8.encode("frames"), 64);
  return { client: both.subarray(0, 32), host: both.subarray(32) };
}

const unreachable = () => new NetworkError({ message: "The relay does not reach that computer." });
const cut = () => new NetworkError({ message: "The connection was cut." });

/** The scope owns the socket from its creation, including while waiting for proof of the host key. */
export const connectTunnel = Effect.fn("Relay.connectTunnel")(function* (
  relay: string,
  key: string,
  Socket: typeof WebSocket,
) {
  const { host, own, client } = yield* Effect.try({
    try: () => {
      const own = x25519.utils.randomSecretKey();
      return { host: bytesOfKey(key), own, client: x25519.getPublicKey(own) };
    },
    catch: networkError,
  });
  const ready = yield* Deferred.make<void, NetworkError>();
  const arrived = yield* Queue.make<Uint8Array, NetworkError | Cause.Done>();
  let next: { seal: ReturnType<typeof counted>; open: ReturnType<typeof counted> } | undefined;
  let window = WINDOW;
  const waiting: Uint8Array[] = [];
  let closed = false;
  const ws = yield* Effect.acquireRelease(
    Effect.try({
      try: () => new Socket(relay.replace(/^http/, "ws") + "/connect/" + key),
      catch: networkError,
    }),
    () => Effect.sync(() => end(false)),
  );
  ws.binaryType = "arraybuffer";
  const send = (type: number, content: Uint8Array) =>
    ws.send(join(next!.seal().encrypt(join(Uint8Array.of(type), content))));
  function flush() {
    while (waiting.length && window > 0) {
      const chunk = waiting.shift()!;
      const part = chunk.subarray(0, Math.min(CHUNK, window));
      if (part.length < chunk.length) waiting.unshift(chunk.subarray(part.length));
      window -= part.length;
      send(Frame.data, part);
    }
  }
  function end(clean: boolean) {
    if (closed) return;
    closed = true;
    waiting.length = 0;
    Deferred.doneUnsafe(ready, Effect.fail(unreachable()));
    if (clean) Queue.endUnsafe(arrived);
    else Queue.failCauseUnsafe(arrived, Cause.fail(cut()));
    ws.onmessage = ws.onclose = ws.onerror = null;
    ws.close();
  }
  function take(bytes: Uint8Array) {
    if (!next) {
      const once = bytes.slice(0, 32);
      const keys = keysOf(own, client, host, once);
      next = { seal: counted(keys.client), open: counted(keys.host) };
      if (next.open().decrypt(bytes.subarray(32))[0] !== Frame.hello) throw Error("Broken frame");
      Deferred.doneUnsafe(ready, Effect.void);
      return;
    }
    const plain = next.open().decrypt(bytes);
    const content = plain.subarray(1);
    if (plain[0] === Frame.data) Queue.offerUnsafe(arrived, content);
    else if (plain[0] === Frame.credit && content.length === 4) {
      window = Math.min(WINDOW, window + new DataView(content.buffer, content.byteOffset).getUint32(0));
      flush();
    } else if (plain[0] === Frame.end) end(true);
    else throw Error("Broken frame");
  }
  ws.onmessage = ({ data }) => {
    try {
      if (typeof data !== "string") take(new Uint8Array(data as ArrayBuffer));
      else if (data === "open" && !next) ws.send(join(Uint8Array.of(1), client));
      else throw Error("Broken frame");
    } catch {
      end(false);
    }
  };
  ws.onclose = ws.onerror = () => end(false);
  yield* Deferred.await(ready).pipe(
    Effect.timeoutOrElse({
      duration: PATIENCE,
      orElse: () => Effect.fail(unreachable()),
    }),
  );

  let owed = 0;
  // Replenish the window only as the reader consumes bytes, never on socket arrival.
  const read = Effect.gen(function* () {
    if (owed >= WINDOW / 4 && !closed) {
      const credit = new Uint8Array(4);
      new DataView(credit.buffer).setUint32(0, owed);
      owed = 0;
      yield* Effect.try({ try: () => send(Frame.credit, credit), catch: networkError });
    }
    const chunk = yield* Queue.take(arrived);
    owed += chunk.length;
    return chunk;
  });
  function write(bytes: Uint8Array) {
    if (closed) throw cut();
    waiting.push(bytes);
    flush();
  }
  return { read, write };
});
export type Tunnel = Effect.Success<ReturnType<typeof connectTunnel>>;

/** Standalone byte stream adapter. Relay requests and subscriptions use the scoped tunnel directly. */
export function openTunnel(relay: string, key: string, Socket: typeof WebSocket): Promise<Stream> {
  const scope = Scope.makeUnsafe();
  const close = Scope.close(scope, Exit.void);
  return Effect.runPromise(
    connectTunnel(relay, key, Socket).pipe(
      Scope.provide(scope),
      Effect.onError(() => close),
      Effect.map(({ read, write }) => ({
        write,
        close: () => {
          Effect.runFork(close);
        },
        async *read() {
          yield* Streams.toAsyncIterable(Streams.fromEffectRepeat(read).pipe(Streams.ensuring(close)));
        },
      })),
    ),
  );
}
