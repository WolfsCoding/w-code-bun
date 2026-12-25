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

/** Resolves once the computer proved that it holds the key. Nothing is sent to it before that. */
export function openTunnel(relay: string, key: string, Socket: typeof WebSocket): Promise<Stream> {
  const host = bytesOfKey(key);
  const ws = new Socket(relay.replace(/^http/, "ws") + "/connect/" + key);
  ws.binaryType = "arraybuffer";
  const own = x25519.utils.randomSecretKey();
  const client = x25519.getPublicKey(own);
  let resolve!: (stream: Stream) => void;
  let reject!: (error: Error) => void;
  const promise = new Promise<Stream>((...both) => ([resolve, reject] = both));
  let next: { seal: ReturnType<typeof counted>; open: ReturnType<typeof counted> } | undefined;
  let window = WINDOW;
  let waiting: Uint8Array[] = [];
  const arrived: Uint8Array[] = [];
  let state: "open" | "ended" | "cut" = "open";
  let wake = () => {};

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
  function end(how: "ended" | "cut") {
    clearTimeout(late);
    if (state === "open") state = how;
    waiting = [];
    wake();
    reject(Error("The relay does not reach that computer."));
    ws.onmessage = ws.onclose = null;
    ws.close();
  }
  async function* read() {
    let owed = 0;
    try {
      for (;;) {
        const chunk = arrived.shift();
        if (chunk) {
          yield chunk;
          owed += chunk.length;
          if (owed >= WINDOW / 4 && state === "open") {
            const credit = new Uint8Array(4);
            new DataView(credit.buffer).setUint32(0, owed);
            owed = 0;
            send(Frame.credit, credit);
          }
        } else if (state === "ended") return;
        else if (state === "cut") throw Error("The connection was cut.");
        else await new Promise<void>((resolve) => (wake = resolve));
      }
    } finally {
      end("cut");
    }
  }
  function take(bytes: Uint8Array) {
    if (!next) {
      const once = bytes.slice(0, 32);
      const keys = keysOf(own, client, host, once);
      next = { seal: counted(keys.client), open: counted(keys.host) };
      if (next.open().decrypt(bytes.subarray(32))[0] !== Frame.hello) throw Error("Broken frame");
      clearTimeout(late);
      resolve({
        read,
        close: () => end("cut"),
        write(bytes) {
          if (state !== "open") throw Error("The connection was cut.");
          waiting.push(bytes);
          flush();
        },
      });
      return;
    }
    const plain = next.open().decrypt(bytes);
    const content = plain.subarray(1);
    if (plain[0] === Frame.data) {
      arrived.push(content);
      wake();
    } else if (plain[0] === Frame.credit && content.length === 4) {
      window = Math.min(WINDOW, window + new DataView(content.buffer, content.byteOffset).getUint32(0));
      flush();
    } else if (plain[0] === Frame.end) end("ended");
    else throw Error("Broken frame");
  }
  const late = setTimeout(() => end("cut"), PATIENCE);
  ws.onmessage = ({ data }) => {
    try {
      if (typeof data !== "string") take(new Uint8Array(data as ArrayBuffer));
      else if (data === "open" && !next) ws.send(join(Uint8Array.of(1), client));
      else throw Error("Broken frame");
    } catch {
      end("cut");
    }
  };
  ws.onclose = () => end("cut");
  return promise;
}
