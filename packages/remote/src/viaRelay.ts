import { Context, Deferred, Effect, Exit, Layer, Scope } from "effect";
import { connect, createServer, type Socket } from "node:net";
import { RemoteError, type Refused } from "./store";
import { HEARTBEAT, register, type Challenge } from "./relay";
import { clientTunnel, hostTunnel, isKey, type Identity, type Tunnel } from "./tunnel";
import type { RelayState } from "./types";
import { relayRequest, type RelayWebhook } from "./webhookQueue";

export type Mailbox = {
  name?: string;
  configure?: (name?: string) => void;
  deliver: (request: Request, receivedAt?: number) => Promise<Response>;
};

const PATIENCE = 15_000;

/** A relay's address as the user typed it, checked. */
export function relayUrl(text: unknown) {
  let url: URL;
  try {
    url = new URL(String(text).trim());
  } catch {
    throw Error("Enter the relay's whole address, such as https://relay.example.com.");
  }
  if (!/^https?:$/.test(url.protocol) || url.username || url.password || url.search || url.hash)
    throw Error("Enter the relay's whole address, such as https://relay.example.com.");
  return url.origin + url.pathname.replace(/\/+$/, "");
}
/** `<relay>/pair#<code>.<host key>`, as the host prints it. */
export function readRelayLink(text: string) {
  const [, base, code, host] = /^(.+)\/pair#([^.]+)\.([\w-]+)$/.exec(text.trim()) ?? [];
  return isKey(host) ? { relay: relayUrl(base), code: decodeURIComponent(code), host } : undefined;
}
const socketAt = (relay: string, path: string) => {
  const ws = new WebSocket(relay.replace(/^http/, "ws") + path);
  ws.binaryType = "arraybuffer";
  return ws;
};
const wireOf = (ws: WebSocket) => ({
  send: (bytes: Uint8Array<ArrayBuffer>) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(bytes);
  },
  close: () => ws.close(),
});

/** Keeps this host registered at a relay, and leads everyone who comes to its gateway. */
const registerHost = Effect.fn("HostRelay.register")(function* (
  { url, key }: { url: string; key: string },
  identity: Identity,
  gatewayPort: () => number,
  mailbox?: Mailbox,
) {
  let state: RelayState = { url, state: "connecting" };

  let wait = 1000;

  const streams = new Set<WebSocket>();
  const settled = yield* Deferred.make<RelayState>();
  function become(next: Omit<RelayState, "url">) {
    state = { url, ...next };
    if (next.state !== "connecting") Deferred.doneUnsafe(settled, Effect.succeed(state));
  }

  function accept(id: string) {
    const ws = socketAt(url, "/accept/" + id);
    streams.add(ws);
    const tunnel = hostTunnel(
      identity,
      () => connect({ host: "127.0.0.1", port: gatewayPort(), allowHalfOpen: true }),
      wireOf(ws),
    );
    // Whoever knows this host's key can knock. They do not get to keep a place by saying nothing.
    const late = setTimeout(() => ws.close(), PATIENCE);
    ws.onmessage = ({ data }) => {
      clearTimeout(late);
      if (typeof data !== "string") tunnel.message(new Uint8Array(data as ArrayBuffer));
    };
    ws.onclose = () => {
      clearTimeout(late);
      streams.delete(ws);
      tunnel.closed();
    };
  }
  const connection = Effect.callback<number>((resume) => {
    let ws: WebSocket;
    try {
      ws = socketAt(url, "/host");
    } catch {
      resume(Effect.succeed(1006));
      return;
    }
    let answered = false;
    let supportsInbox = false;
    let late = setTimeout(() => ws.close(), PATIENCE);
    ws.onmessage = ({ data }) => {
      if (state.state === "online") {
        clearTimeout(late);
        late = setTimeout(() => ws.close(), HEARTBEAT * 2.5);
      }
      try {
        const message = JSON.parse(String(data)) as Partial<Challenge> & {
          ready?: true;
          guests?: true;
          open?: string;
          webhook?: RelayWebhook;
        };
        if (message.challenge && isKey(message.key) && !answered) {
          answered = true;
          supportsInbox = message.inbox === true;
          ws.send(JSON.stringify(register(message as Challenge, identity, key)));
        } else if (message.ready) {
          clearTimeout(late);
          late = setTimeout(() => ws.close(), HEARTBEAT * 2.5);
          wait = 1000;
          if (mailbox && supportsInbox) {
            mailbox.configure = (name) => {
              mailbox.name = name;
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ inbox: name ?? null }));
            };
            mailbox.configure(mailbox.name);
          }
          become({ state: "online", ...(message.guests && { guests: true }) });
        } else if (message.webhook && mailbox?.name && state.state === "online" && supportsInbox) {
          const hook = message.webhook;
          void mailbox
            .deliver(relayRequest(hook), hook.receivedAt)
            .then(() => {
              if (ws.readyState === WebSocket.OPEN) ws.send(JSON.stringify({ received: hook.id }));
            })
            .catch(() => ws.close());
        } else if (state.state === "online" && /^[\w-]{32}$/.test(message.open ?? ""))
          accept(message.open!);
      } catch {
        ws.close();
      }
    };
    ws.onclose = ({ code }) => {
      if (mailbox) mailbox.configure = undefined;
      clearTimeout(late);
      resume(Effect.succeed(code));
    };
    return Effect.sync(() => {
      clearTimeout(late);
      ws.onmessage = ws.onclose = null;
      ws.close();
    });
  });
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      for (const ws of streams) ws.close();
      Deferred.doneUnsafe(settled, Effect.succeed(state));
    }),
  );
  yield* Effect.forkScoped(
    Effect.forever(
      Effect.gen(function* () {
        const code = yield* connection;
        const error =
          code === 4003
            ? "The relay refused this computer. Check the access key."
            : code === 4000
              ? "Another W Code with this profile's key took this place."
              : "The relay does not answer. Trying again.";
        become({ state: "failed", error });
        // Two copies of one profile would otherwise push each other out all the time.
        if (code === 4000) wait = 60_000;
        yield* Effect.sleep(wait);
        wait = Math.min(wait * 2, 60_000);
      }),
    ),
    { startImmediately: true },
  );
  return {
    get state() {
      return state;
    },
    settled: Deferred.await(settled),
  };
});

export class HostRelay extends Context.Service<HostRelay, { join: typeof registerHost }>()(
  "@w-code/remote/HostRelay",
) {
  static readonly live = Layer.succeed(HostRelay, { join: registerHost });
}

export function joinRelay(...args: Parameters<typeof registerHost>) {
  const scope = Scope.makeUnsafe();
  const joined = Effect.runSync(registerHost(...args).pipe(Scope.provide(scope)));
  return {
    get state() {
      return joined.state;
    },
    settled: Effect.runPromise(joined.settled),
    close: () => {
      void Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}

/** A loopback port in front of a host behind a relay, as `ssh -L` gives one. */
export const relayForwardEffect = Effect.fn("HostRelay.forward")(function* (
  relay: string,
  host: string,
) {
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const ws = socketAt(relay, "/connect/" + host);
    socket.once("close", () => ws.close());
    let tunnel: Tunnel | undefined;
    const late = setTimeout(() => ws.close(), PATIENCE);
    ws.onmessage = ({ data }) => {
      if (typeof data !== "string") {
        clearTimeout(late);
        return tunnel?.message(new Uint8Array(data as ArrayBuffer));
      }
      if (data === "open" && !tunnel) tunnel = clientTunnel(host, socket, wireOf(ws));
    };
    ws.onclose = () => {
      clearTimeout(late);
      if (tunnel) tunnel.closed();
      else socket.resetAndDestroy();
    };
  });
  yield* Effect.callback<void, RemoteError | Refused>((resume) => {
    server.once("error", (cause) => resume(Effect.fail(RemoteError.from(cause))));
    server.listen(0, "127.0.0.1", () => resume(Effect.void));
    return Effect.sync(() => {
      server.close();
    });
  });
  const exited = Promise.withResolvers<string>();
  return {
    port: (server.address() as { port: number }).port,
    exited: exited.promise,
    stop() {
      server.close();
      for (const socket of sockets) socket.destroy();
      exited.resolve("");
    },
  };
});

export function relayForward(relay: string, host: string) {
  return Effect.runPromise(relayForwardEffect(relay, host));
}
