import { Context, Data as EffectData, Effect, Exit, Layer, Scope } from "effect";
import type { ServerWebSocket } from "bun";
import { createHmac, hkdfSync, timingSafeEqual } from "node:crypto";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { agree, FRAME_LIMIT, isKey, newIdentity, WINDOW, type Identity } from "./tunnel";
import { webhookQueue } from "./webhookQueue";

/*
 * The relay: a meeting point for hosts and those who hold their pairing link. It splices two
 * WebSockets and can read neither. Paths:
 *
 *   /host             a host registers. It answers a challenge with the relay's access key and
 *                     its own key, then hears {"open": <id>} for everyone who wants in
 *   /accept/<id>      the host takes that connection
 *   /connect/<key>    a client asks for the host with this key, and hears "open" once it is there
 *
 * A browser has no other place to get the guest page from, so the relay serves that one too.
 */
export type Challenge = { challenge: string; key: string; inbox?: true };
export type Registration = { host: string; access: string; proof: string };

const mac = (key: Uint8Array | string, text: string) =>
  createHmac("sha256", key).update(text).digest("base64url");
/** What a host answers to a challenge. Neither key is sent, and the answer fits this one only. */
export function register({ challenge, key }: Challenge, identity: Identity, accessKey: string) {
  const text = [challenge, key, identity.publicKey].join(".");
  return {
    host: identity.publicKey,
    access: mac(accessKey, "access." + text),
    proof: mac(proofKey(agree(identity, key)), "host." + text),
  } satisfies Registration;
}
const proofKey = (shared: Uint8Array) =>
  Buffer.from(hkdfSync("sha256", shared, "", "w-code relay register 1", 32));
function same(a: unknown, b: string) {
  if (typeof a !== "string") return false;
  const [left, right] = [Buffer.from(a), Buffer.from(b)];
  return left.length === right.length && timingSafeEqual(left, right);
}

type Data =
  | { role: "host"; ask: Challenge; own: Identity; key?: string; late?: Timer }
  | { role: "client"; host: string; id: string; peer?: Peer; late?: Timer }
  | { role: "accept"; id: string; peer?: Peer };
type Peer = ServerWebSocket<Data>;
type Host = { socket: Peer; clients: Set<Peer> };

const MAX_HOSTS = 500;
const MAX_CLIENTS = 64;
const REGISTER_LIMIT = 1024;
export const HEARTBEAT = 30_000;
const about = `This is a W Code relay.

If a pairing link brought you here, do not open it in a browser. Paste it in W Code on another
computer, under W Connect > Add a machine, or scan it with the W Code app.
`;

const guestPage: Record<string, string> = {
  "/guest": "guest/index.html",
  "/guest/guest.js": "guest/guest.js",
  "/guest/guest.css": "guest/guest.css",
  "/pair/pair.css": "pair/pair.css",
  "/inter.woff2": "inter.woff2",
  "/connect.svg": "connect.svg",
};
const guestHeaders = {
  "Cache-Control": "no-store",
  "X-Content-Type-Options": "nosniff",
  "Referrer-Policy": "no-referrer",
  "Content-Security-Policy":
    "default-src 'none'; script-src 'self'; style-src 'self'; font-src 'self'; img-src 'self'; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
};

export type RelayOptions = {
  /** Only hosts that know it may register. */
  accessKey: string;
  hostname?: string;
  port?: number;
  /** How long a side may take to answer. */
  patience?: number;
  /** The built workbench, for the guest page in it. Without one, guests cannot come in here. */
  assets?: string;
};
export class RelayError extends EffectData.TaggedError("RelayError")<{ message: string }> {}
export class RelayServer extends Context.Service<RelayServer, { port: number; url: string }>()(
  "@w-code/remote/RelayServer",
) {
  static layer(options: RelayOptions) {
    return Layer.effect(RelayServer, listenRelay(options));
  }
}

const listenRelay = Effect.fn("RelayServer.listen")(function* ({
  accessKey,
  hostname = "127.0.0.1",
  port = 4790,
  patience = 10_000,
  assets = "",
}: RelayOptions) {
  if (accessKey.length < 16)
    return yield* Effect.fail(
      new RelayError({ message: "The relay's access key needs at least 16 characters." }),
    );
  const guests = !!assets && existsSync(join(assets, "guest/index.html"));
  const hosts = new Map<string, Host>();
  const inboxes = webhookQueue((host, message) => {
    const socket = hosts.get(host)?.socket;
    return !!socket && socket.send(message) !== 0;
  });
  const waiting = new Map<string, Peer>();

  function leave(client: Peer, data: Extract<Data, { role: "client" }>) {
    cancel(data.late);
    waiting.delete(data.id);
    hosts.get(data.host)?.clients.delete(client);
  }
  function registered(ws: Peer, data: Extract<Data, { role: "host" }>, message: string) {
    const { host, access, proof } = JSON.parse(message) as Partial<Registration>;
    if (!isKey(host)) return false;
    const text = [data.ask.challenge, data.ask.key, host].join(".");
    if (!same(access, mac(accessKey, "access." + text))) return false;
    if (!same(proof, mac(proofKey(agree(data.own, host)), "host." + text))) return false;
    if (!hosts.has(host) && hosts.size >= MAX_HOSTS) return false;
    cancel(data.late);
    data.key = host;
    // The same host again, after a connection that broke. Its open streams go on.
    const before = hosts.get(host);
    hosts.set(host, { socket: ws, clients: before?.clients ?? new Set() });
    before?.socket.close(4000, "Replaced");
    ws.send(JSON.stringify({ ready: true, ...(guests && { guests }) }));
    return true;
  }
  const deadlines = new Set<Timer>();
  function deadline(ws: Peer, code: number, reason: string) {
    const timer = setTimeout(() => {
      deadlines.delete(timer);
      ws.close(code, reason);
    }, patience);
    deadlines.add(timer);
    return timer;
  }
  function cancel(timer?: Timer) {
    if (timer) {
      clearTimeout(timer);
      deadlines.delete(timer);
    }
  }
  const server = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        Bun.serve<Data>({
          hostname,
          port,
          maxRequestBodySize: 256 * 1024,
          fetch(request, server) {
            const { pathname } = new URL(request.url);
            if (request.headers.get("upgrade")?.toLowerCase() !== "websocket") {
              if (request.method === "POST" && pathname.startsWith("/inbox/"))
                return inboxes.receive(request);
              if (guests && request.method === "GET" && Object.hasOwn(guestPage, pathname))
                return new Response(Bun.file(join(assets, guestPage[pathname])), {
                  headers: guestHeaders,
                });
              return request.method === "GET" && (pathname === "/" || pathname === "/pair")
                ? new Response(about, { headers: { "X-Content-Type-Options": "nosniff" } })
                : new Response(null, { status: 404 });
            }
            const [, role, name = "", ...rest] = pathname.split("/");
            const take = (data: Data) =>
              server.upgrade(request, { data }) ? undefined : new Response(null, { status: 400 });
            if (rest.length) return new Response(null, { status: 404 });
            if (role === "host" && !name) {
              const own = newIdentity();
              const challenge = Buffer.from(crypto.getRandomValues(new Uint8Array(32))).toString(
                "base64url",
              );
              return take({ role, own, ask: { challenge, key: own.publicKey } });
            }
            if (role === "accept" && waiting.has(name)) return take({ role, id: name });
            if (role === "connect" && isKey(name)) {
              const host = hosts.get(name);
              if (!host) return new Response("That machine is not connected.", { status: 404 });
              if (host.clients.size >= MAX_CLIENTS) return new Response(null, { status: 503 });
              const id = Buffer.from(crypto.getRandomValues(new Uint8Array(24))).toString("base64url");
              return take({ role: "client", host: name, id });
            }
            return new Response(null, { status: 404 });
          },
          websocket: {
            maxPayloadLength: Math.max(FRAME_LIMIT, REGISTER_LIMIT),
            // A side that sends more than its window is not W Code.
            backpressureLimit: WINDOW * 2,
            closeOnBackpressureLimit: true,
            idleTimeout: 120,
            open(ws) {
              const { data } = ws;
              if (data.role === "host") {
                data.late = deadline(ws, 4003, "Too late");
                ws.send(JSON.stringify({ ...data.ask, inbox: true }));
              } else if (data.role === "client") {
                const host = hosts.get(data.host);
                if (!host || host.clients.size >= MAX_CLIENTS) return ws.close(4004, "Not connected");
                host.clients.add(ws);
                waiting.set(data.id, ws);
                data.late = deadline(ws, 4004, "No answer");
                host.socket.send(JSON.stringify({ open: data.id }));
              } else {
                const client = waiting.get(data.id);
                if (!client) return ws.close(4004, "Gone");
                waiting.delete(data.id);
                const other = client.data as Extract<Data, { role: "client" }>;
                cancel(other.late);
                other.peer = ws;
                data.peer = client;
                client.send("open");
              }
            },
            message(ws, message) {
              const { data } = ws;
              if (data.role !== "host") {
                if (typeof message === "string" || !data.peer) return ws.close(4003, "Unexpected");
                data.peer.send(message);
                return;
              }
              try {
                if (typeof message === "string" && !data.key && registered(ws, data, message)) return;
                if (
                  typeof message === "string" &&
                  message.length <= REGISTER_LIMIT &&
                  data.key &&
                  hosts.get(data.key)?.socket === ws
                ) {
                  const { inbox, received } = JSON.parse(message);
                  if (inbox === null || (typeof inbox === "string" && /^[\w-]{43}$/.test(inbox))) {
                    inboxes.configure(data.key, inbox);
                    return;
                  }
                  if (typeof received === "string") {
                    inboxes.acknowledge(data.key, received);
                    return;
                  }
                }
              } catch {
                // Not a registration.
              }
              ws.close(4003, "Refused");
            },
            close(ws) {
              const { data } = ws;
              if (data.role === "host") {
                cancel(data.late);
                if (!data.key || hosts.get(data.key)?.socket !== ws) return;
                for (const client of hosts.get(data.key)!.clients) client.close(4004, "Not connected");
                hosts.delete(data.key);
                inboxes.offline(data.key);
                return;
              }
              if (data.role === "client") leave(ws, data);
              data.peer?.close();
            },
          },
        }),
      catch: (cause) =>
        new RelayError({
          message: cause instanceof Error ? cause.message : "Could not start the relay.",
        }),
    }),
    (server) =>
      Effect.promise(() => {
        for (const timer of deadlines) clearTimeout(timer);
        return server.stop(true);
      }),
  );
  // A host that hears nothing for a while connects again.
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        yield* Effect.sleep(HEARTBEAT);
        inboxes.prune();
        for (const { socket } of hosts.values()) socket.send('{"alive":true}');
      }),
    ),
  );
  return { port: server.port!, url: `http://${hostname}:${server.port}` };
});

export function startRelay(options: RelayOptions) {
  const scope = Scope.makeUnsafe();
  const context = Effect.runSync(Layer.buildWithScope(RelayServer.layer(options), scope));
  return {
    ...Context.get(context, RelayServer),
    stop: () => Effect.runPromise(Scope.close(scope, Exit.void)),
  };
}
