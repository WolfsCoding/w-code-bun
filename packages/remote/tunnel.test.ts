import { afterEach, expect, test } from "bun:test";
import {
  createCipheriv,
  createDecipheriv,
  createHash,
  createPrivateKey,
  createPublicKey,
  diffieHellman,
  hkdfSync,
  randomBytes,
} from "node:crypto";
import { connect, createServer, type Server, type Socket } from "node:net";
import { once } from "node:events";
import { clientTunnel, hostTunnel, newIdentity, WINDOW, type Tunnel } from "./tunnel";

let servers: Server[] = [];
let sockets: Socket[] = [];
afterEach(() => {
  for (const socket of sockets) socket.destroy();
  for (const server of servers) server.close();
  servers = [];
  sockets = [];
});
async function listen() {
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true });
  servers.push(server);
  server.on("connection", (socket) => {
    sockets.push(socket);
    socket.on("error", () => {});
  });
  server.listen(0, "127.0.0.1");
  await once(server, "listening");
  const port = (server.address() as { port: number }).port;
  return {
    next: once(server, "connection").then(([socket]) => socket as Socket),
    connect() {
      const socket = connect({ host: "127.0.0.1", port, allowHalfOpen: true });
      sockets.push(socket);
      socket.on("error", () => {});
      return socket;
    },
  };
}
type Side = "client" | "host";
/** What the relay does with the nth message of a side. It passes on whatever this returns. */
type Attack = (from: Side, bytes: Buffer, nth: number) => Uint8Array[];

/** An app and a gateway with a relay between them that may misbehave. */
async function through(attack: Attack = (_, bytes) => [bytes], posing = false) {
  const identity = newIdentity();
  const [near, far] = [await listen(), await listen()];
  const app = near.connect();
  const inner = await near.next;
  const seen: { from: Side; bytes: Buffer }[] = [];
  const tunnels: Partial<Record<Side, Tunnel>> = {};
  const count = { client: 0, host: 0 };
  const begun = Promise.withResolvers<void>();
  const wire = (from: Side) => {
    const to = from === "client" ? "host" : "client";
    return {
      send(bytes: Uint8Array) {
        seen.push({ from, bytes: Buffer.from(bytes) });
        const out = attack(from, Buffer.from(bytes), count[from]++);
        if (count.client === 2) begun.resolve();
        queueMicrotask(() => out.forEach((message) => tunnels[to]!.message(message)));
      },
      close: () =>
        queueMicrotask(() => {
          tunnels.client!.closed();
          tunnels.host!.closed();
        }),
    };
  };
  tunnels.host = hostTunnel(posing ? newIdentity() : identity, far.connect, wire("host"));
  tunnels.client = clientTunnel(identity.publicKey, inner, wire("client"));
  /** `begun`: the client has sent its key and its first bytes. */
  return { app, gateway: far.next, seen, begun: begun.promise };
}
async function all(socket: Socket) {
  const parts: Buffer[] = [];
  socket.on("data", (part: Buffer) => parts.push(part));
  const ended = Promise.withResolvers<boolean>();
  socket.on("end", () => ended.resolve(true));
  socket.on("close", () => ended.resolve(false));
  socket.resume();
  return { whole: await ended.promise, bytes: Buffer.concat(parts) };
}

test("large transfers arrive whole in both directions, and each side ends by itself", async () => {
  const { app, gateway, seen } = await through();
  const [up, down] = [randomBytes(5_000_000), randomBytes(3_000_000)];
  up.write("GET /secret-path");
  const back = all(app);
  app.end(up);
  const got = await all(await gateway);
  expect(got.whole).toBeTrue();
  expect(got.bytes.equals(up)).toBeTrue();
  // The request has ended, and the answer still comes.
  (await gateway).end(down);
  const answer = await back;
  expect(answer.whole).toBeTrue();
  expect(answer.bytes.equals(down)).toBeTrue();
  const passed = Buffer.concat(seen.map(({ bytes }) => bytes));
  expect(passed.includes("secret-path")).toBeFalse();
  expect(passed.includes(up.subarray(1000, 1032))).toBeFalse();
});

test("a relay that poses as the host gets nothing of the request", async () => {
  const { app, gateway, seen } = await through(undefined, true);
  app.write("POST /pair the-code");
  const { whole, bytes } = await all(app);
  expect({ whole, size: bytes.length }).toEqual({ whole: false, size: 0 });
  // The client's one-time key is all it ever sent.
  expect(seen.filter(({ from }) => from === "client").map(({ bytes }) => bytes.length)).toEqual([33]);
  expect((await all(await gateway)).bytes.length).toBe(0);
});

// Message 0 of the client is its key, 1 is "first " and 2 is "rm -rf /".
const attacks: Record<string, () => Attack> = {
  "changes a byte": () => (from, bytes, nth) => {
    if (from === "client" && nth === 2) bytes[3] ^= 1;
    return [bytes];
  },
  "cuts a message short": () => (from, bytes, nth) =>
    from === "client" && nth === 2 ? [bytes.subarray(0, -1)] : [bytes],
  "sends one twice": () => (from, bytes, nth) =>
    from === "client" && nth === 1 ? [bytes, bytes] : [bytes],
  "leaves one out": () => (from, bytes, nth) => (from === "client" && nth === 1 ? [] : [bytes]),
  "swaps two": () => {
    let held: Buffer | undefined;
    return (from, bytes, nth) => {
      if (from !== "client" || nth === 0) return [bytes];
      if (nth === 1) return ((held = bytes), []);
      return nth === 2 ? [bytes, held!] : [bytes];
    };
  },
  "makes one up": () => (from, bytes, nth) =>
    from === "client" && nth === 2 ? [randomBytes(40)] : [bytes],
  "sends an empty one": () => (from, bytes, nth) =>
    from === "client" && nth === 2 ? [Buffer.alloc(0)] : [bytes],
  "sends one back to its sender": () => {
    let own: Buffer | undefined;
    return (from, bytes, nth) => {
      if (from === "host" && nth === 0) own = bytes.subarray(32);
      return from === "client" && nth === 2 ? [own!] : [bytes];
    };
  },
};
for (const [name, attack] of Object.entries(attacks))
  test(`a relay that ${name} cuts the connection and changes nothing`, async () => {
    const { app, gateway, begun } = await through(attack());
    const far = await gateway;
    const got = all(far);
    const near = all(app);
    app.setNoDelay();
    app.write("first ");
    await begun;
    app.write("rm -rf /");
    const { whole, bytes } = await got;
    expect(whole).toBeFalse();
    expect(["", "first "]).toContain(bytes.toString());
    expect((await near).whole).toBeFalse();
  });

test("a recorded connection cannot be played to the host again", async () => {
  const identity = newIdentity();
  const [near, far] = [await listen(), await listen()];
  const app = near.connect();
  const inner = await near.next;
  const recorded: Buffer[] = [];
  const first = Promise.withResolvers<void>();
  const client = clientTunnel(identity.publicKey, inner, {
    send(bytes) {
      recorded.push(Buffer.from(bytes));
      queueMicrotask(() => host.message(bytes));
      if (recorded.length === 2) first.resolve();
    },
    close() {},
  });
  const host = hostTunnel(identity, far.connect, {
    send: (bytes) => queueMicrotask(() => client.message(bytes)),
    close() {},
  });
  app.write("delete everything");
  await first.promise;

  const target = await listen();
  let cut = false;
  const again = hostTunnel(identity, target.connect, { send() {}, close: () => (cut = true) });
  for (const bytes of recorded) again.message(bytes);
  expect(cut).toBeTrue();
  expect((await all(await target.next)).bytes.length).toBe(0);
});

test("a key that would make the shared secret known is refused", async () => {
  const weak = Buffer.alloc(32);
  let cut = 0;
  const host = hostTunnel(
    newIdentity(),
    () => {
      throw Error("Nothing may reach the gateway");
    },
    { send: () => expect.unreachable(), close: () => cut++ },
  );
  host.message(Buffer.concat([Buffer.of(1), weak]));
  expect(cut).toBe(1);

  const near = await listen();
  const app = near.connect();
  const client = clientTunnel(newIdentity().publicKey, await near.next, {
    send() {},
    close: () => cut++,
  });
  client.message(Buffer.concat([weak, randomBytes(17)]));
  expect(cut).toBe(2);
  expect((await all(app)).whole).toBeFalse();
});

/** The client's side as docs/architecture.md describes it, written without tunnel.ts. */
function byHand(host: string) {
  const own = newIdentity();
  const raw = (key: string) => Buffer.from(key, "base64url");
  const jwk = { kty: "OKP", crv: "X25519" };
  const shared = (other: string) =>
    diffieHellman({
      privateKey: createPrivateKey({
        key: { ...jwk, x: own.publicKey, d: own.privateKey },
        format: "jwk",
      }),
      publicKey: createPublicKey({ key: { ...jwk, x: other }, format: "jwk" }),
    });
  let keys: Buffer;
  const sent = { count: 0 };
  const taken = { count: 0 };
  const nonce = (counter: { count: number }) => {
    const bytes = Buffer.alloc(12);
    bytes.writeBigUInt64BE(BigInt(counter.count++), 4);
    return bytes;
  };
  const open = (sealed: Buffer) => {
    const decipher = createDecipheriv("aes-256-gcm", keys.subarray(32), nonce(taken));
    decipher.setAuthTag(sealed.subarray(-16));
    return Buffer.concat([decipher.update(sealed.subarray(0, -16)), decipher.final()]);
  };
  return {
    hello: Buffer.concat([Buffer.of(1), raw(own.publicKey)]),
    answer(bytes: Buffer) {
      const once = bytes.subarray(0, 32);
      const salt = createHash("sha256")
        .update(Buffer.concat([Buffer.from("w-code relay 1"), raw(host), raw(own.publicKey), once]))
        .digest();
      const secret = Buffer.concat([shared(host), shared(once.toString("base64url"))]);
      keys = Buffer.from(hkdfSync("sha256", secret, salt, "frames", 64));
      return open(bytes.subarray(32));
    },
    open,
    seal(type: number, content: Uint8Array = Buffer.alloc(0)) {
      const cipher = createCipheriv("aes-256-gcm", keys.subarray(0, 32), nonce(sent));
      const body = cipher.update(Buffer.concat([Buffer.of(type), content]));
      return Buffer.concat([body, cipher.final(), cipher.getAuthTag()]);
    },
  };
}
async function handMade() {
  const identity = newIdentity();
  const far = await listen();
  const replies: Buffer[] = [];
  let waiting: (() => void) | undefined;
  let cut = false;
  const host = hostTunnel(identity, far.connect, {
    send(bytes) {
      replies.push(Buffer.from(bytes));
      waiting?.();
    },
    close: () => (cut = true),
  });
  const client = byHand(identity.publicKey);
  host.message(client.hello);
  expect(client.answer(replies.shift()!)).toEqual(Buffer.of(0));
  return {
    client,
    host,
    gateway: await far.next,
    cut: () => cut,
    async reply() {
      if (!replies.length) await new Promise<void>((resolve) => (waiting = resolve));
      return client.open(replies.shift()!);
    },
  };
}

test("a client written from the documentation gets through", async () => {
  const { client, host, gateway, reply } = await handMade();
  host.message(client.seal(1, Buffer.from("hello")));
  gateway.resume();
  const [data] = await once(gateway, "data");
  expect(data.toString()).toBe("hello");
  gateway.write("hi");
  expect(await reply()).toEqual(Buffer.concat([Buffer.of(1), Buffer.from("hi")]));
  gateway.end();
  expect(await reply()).toEqual(Buffer.of(3));
});

test("a client that sends more than its window is cut off", async () => {
  const { client, host, cut } = await handMade();
  const chunk = Buffer.alloc(32 * 1024);
  for (let size = 0; size < WINDOW; size += chunk.length) host.message(client.seal(1, chunk));
  expect(cut()).toBeFalse();
  host.message(client.seal(1, Buffer.of(1)));
  expect(cut()).toBeTrue();
});

test("a frame of an unknown type is refused", async () => {
  const { client, host, cut } = await handMade();
  host.message(client.seal(9));
  expect(cut()).toBeTrue();
});
