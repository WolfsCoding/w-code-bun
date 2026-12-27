import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  generateKeyPairSync,
  hkdfSync,
} from "node:crypto";
import type { Socket } from "node:net";

/*
 * One TCP connection to a host, inside one WebSocket the relay passes on. See "What crosses a
 * relay" in docs/architecture.md. All of it is sealed for the two ends:
 *
 *   client → host   0x01, client's one-time X25519 key (32 bytes)
 *   host → client   host's one-time key (32 bytes), then a sealed HELLO
 *   both ways       sealed frames: one type byte and its content
 *
 * Keys: HKDF-SHA256 of DH(client one-time, host's own) and DH(both one-time), salted with a hash
 * of every public key, one key a direction. Frames: AES-256-GCM, whose nonce counts them.
 */
export type Identity = { publicKey: string; privateKey: string };
type Wire = {
  send: (bytes: Uint8Array<ArrayBuffer>) => void;
  close: () => void;
};
const VERSION = 1;
const enum Frame {
  Hello,
  Data,
  Credit,
  End,
}
const CHUNK = 32 * 1024;
/** What one side may send before the other said it passed it on. The relay never holds more. */
export const WINDOW = 512 * 1024;
export const FRAME_LIMIT = CHUNK + 64;
export const isKey = (text: unknown): text is string =>
  typeof text === "string" && /^[A-Za-z0-9_-]{43}$/.test(text);

const jwk = { kty: "OKP", crv: "X25519" };
export function agree(own: Identity, other: string) {
  // Throws for a key that makes every shared secret the same.
  return diffieHellman({
    privateKey: createPrivateKey({
      key: { ...jwk, x: own.publicKey, d: own.privateKey },
      format: "jwk",
    }),
    publicKey: createPublicKey({ key: { ...jwk, x: other }, format: "jwk" }),
  });
}
export function newIdentity(): Identity {
  const { x, d } = generateKeyPairSync("x25519").privateKey.export({ format: "jwk" });
  return { publicKey: x!, privateKey: d! };
}
const raw = (key: string) => Buffer.from(key, "base64url");
function keysOf(shared: Uint8Array[], host: string, client: string, once: string) {
  const salt = createHash("sha256").update("w-code relay 1");
  for (const key of [host, client, once]) salt.update(raw(key));
  const both = Buffer.from(hkdfSync("sha256", Buffer.concat(shared), salt.digest(), "frames", 64));
  return { client: both.subarray(0, 32), host: both.subarray(32) };
}
function counter() {
  let count = 0;
  return () => {
    const nonce = Buffer.alloc(12);
    nonce.writeUIntBE(count++, 6, 6);
    return nonce;
  };
}
function sealer(key: Uint8Array) {
  const next = counter();
  return (type: Frame, content: Uint8Array = new Uint8Array()) => {
    const cipher = createCipheriv("aes-256-gcm", key, next());
    const body = [cipher.update(Buffer.of(type)), cipher.update(content), cipher.final()];
    return Buffer.concat([...body, cipher.getAuthTag()]);
  };
}
function opener(key: Uint8Array) {
  const next = counter();
  return (sealed: Uint8Array) => {
    if (sealed.length < 17) throw Error("Broken frame");
    const decipher = createDecipheriv("aes-256-gcm", key, next(), { authTagLength: 16 });
    decipher.setAuthTag(sealed.subarray(-16));
    const plain = Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
    return { type: plain[0] as Frame, content: plain.subarray(1) };
  };
}

/** Passes a TCP connection through sealed frames, no faster than the other end takes it. */
function pipe(socket: Socket, wire: Wire, seal: ReturnType<typeof sealer>) {
  let window = WINDOW;
  /** What arrived and was not credited back, and how much of that the socket took. */
  let owed = 0;
  let taken = 0;
  let sent = false;
  let received = false;
  let waiting: Buffer[] = [];
  let ended = false;
  const finish = () => {
    if (sent && received) wire.close();
  };
  function flush() {
    while (waiting.length && window > 0) {
      const chunk = waiting.shift()!;
      const part = chunk.subarray(0, Math.min(CHUNK, window));
      if (part.length < chunk.length) waiting.unshift(chunk.subarray(part.length));
      window -= part.length;
      wire.send(seal(Frame.Data, part));
    }
    if (waiting.length) return void socket.pause();
    socket.resume();
    if (ended && !sent) {
      sent = true;
      wire.send(seal(Frame.End));
      finish();
    }
  }
  socket.on("data", (bytes: Buffer) => {
    waiting.push(bytes);
    flush();
  });
  socket.on("end", () => {
    ended = true;
    flush();
  });
  socket.on("error", () => wire.close());
  socket.on("close", () => {
    // Without an End the other side knows that this was cut off.
    if (!sent || !received) wire.close();
  });
  socket.resume();
  return {
    take({ type, content }: { type: Frame; content: Buffer }) {
      if (type === Frame.Data && !received) {
        owed += content.length;
        if (owed > WINDOW) throw Error("Broken frame");
        socket.write(content, () => {
          taken += content.length;
          if (taken < WINDOW / 4 || received) return;
          const credit = Buffer.alloc(4);
          credit.writeUInt32BE(taken);
          owed -= taken;
          taken = 0;
          wire.send(seal(Frame.Credit, credit));
        });
      } else if (type === Frame.Credit && content.length === 4) {
        window = Math.min(WINDOW, window + content.readUInt32BE());
        flush();
      } else if (type === Frame.End) {
        received = true;
        socket.end();
        finish();
      } else throw Error("Broken frame");
    },
    /** The WebSocket is gone. `destroy` would look like an end here, as if everything had come. */
    cut() {
      if (!sent || !received) socket.resetAndDestroy();
    },
  };
}
export type Tunnel = {
  message: (bytes: Uint8Array) => void;
  closed: () => void;
};

/** The end that wants to reach the host with this key. Nothing is sent before the host proved it. */
export function clientTunnel(host: string, socket: Socket, wire: Wire): Tunnel {
  const own = newIdentity();
  let open: ReturnType<typeof opener> | undefined;
  let stream: ReturnType<typeof pipe> | undefined;
  socket.pause();
  wire.send(Buffer.concat([Buffer.of(VERSION), raw(own.publicKey)]));
  return guarded(
    () => socket,
    wire,
    () => stream,
    (bytes) => {
      if (stream) return stream.take(open!(bytes));
      const once = Buffer.from(bytes.subarray(0, 32)).toString("base64url");
      if (!isKey(once)) throw Error("Broken frame");
      const keys = keysOf([agree(own, host), agree(own, once)], host, own.publicKey, once);
      open = opener(keys.host);
      if (open(bytes.subarray(32)).type !== Frame.Hello) throw Error("Broken frame");
      stream = pipe(socket, wire, sealer(keys.client));
    },
  );
}
/** The host's end. `connect` opens the connection to its own gateway, once a client said hello. */
export function hostTunnel(identity: Identity, connect: () => Socket, wire: Wire): Tunnel {
  let open: ReturnType<typeof opener> | undefined;
  let stream: ReturnType<typeof pipe> | undefined;
  let socket: Socket | undefined;
  return guarded(
    () => socket,
    wire,
    () => stream,
    (bytes) => {
      if (stream) return stream.take(open!(bytes));
      const client = Buffer.from(bytes.subarray(1)).toString("base64url");
      if (bytes[0] !== VERSION || !isKey(client)) throw Error("Broken frame");
      const once = newIdentity();
      const shared = [agree(identity, client), agree(once, client)];
      const keys = keysOf(shared, identity.publicKey, client, once.publicKey);
      open = opener(keys.client);
      const seal = sealer(keys.host);
      socket = connect();
      wire.send(Buffer.concat([raw(once.publicKey), seal(Frame.Hello)]));
      stream = pipe(socket, wire, seal);
    },
  );
}
/** Ends both sides at the first byte that is not what the other end sealed next. */
function guarded(
  socket: () => Socket | undefined,
  wire: Wire,
  stream: () => ReturnType<typeof pipe> | undefined,
  message: (bytes: Uint8Array) => void,
): Tunnel {
  let over = false;
  const closed = () => {
    if (over) return;
    over = true;
    const open = stream();
    if (open) open.cut();
    else socket()?.resetAndDestroy();
  };
  return {
    closed,
    message(bytes) {
      if (over) return;
      try {
        message(bytes);
      } catch {
        closed();
        wire.close();
      }
    },
  };
}
