import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope, Semaphore } from "effect";
import type { GuestShare } from "./guests";
import type { ServerWebSocket } from "bun";
import type { Socket } from "node:net";
import { addresses, isOwnHost, mayConnect, ownNames } from "./network";
import { UnknownPage } from "@w-code/contracts/sync";
import { dialLocalEffect, servePort, tunnelPort, type ServedPort } from "./ports";
import { attempt, PairedDevices, Refused, RemoteError, waitFor, type RemoteStore } from "./store";
import type { Device, Endpoint, HostDescriptor, NetworkMode, PairReply } from "./types";

/** Every socket names the session it was opened with, so that revoking it closes the socket. */
export type SocketData = {
  device?: string;
  page?: string;
  service?: "terminal" | "browser";
  /** Who makes calls over this socket. */
  caller?: { page?: string; device?: Device };
  /** A connection to a local port of this computer, which the socket carries. */
  local?: { socket: Socket; pipe?: ServedPort };
};
type Upgrade = (request: Request, data: SocketData, headers: Record<string, string>) => boolean;

export type GatewayDeps = {
  store: RemoteStore;
  /** Serves the workbench's files to anyone. `host` and `secure` name the page's own address. */
  asset: (path: string, host: string, request: Request) => Promise<Response>;
  /** Answers a call of a paired device. */
  call: (method: string, request: Request, device: Device) => Promise<Response>;
  /** Opens a terminal or change socket. False when the path is not one. */
  upgrade: (request: Request, path: string, device: Device, accept: Upgrade) => boolean;
  /** Hears that a device lost its access or signed out. */
  left: (device: string) => void;
  /** Answers a guest's request, or nothing when the path is none of its routes. */
  guest?: (request: Request, path: string, who: string) => Promise<Response> | undefined;
  /** Answers an agent outside W Code, or nothing when the request is not from one. */
  outside?: (request: Request, path: string, who: string) => Promise<Response> | undefined;
  websocket: Bun.WebSocketHandler<SocketData>;
  /** The app's own ports, which no device gets a connection to. */
  ownPorts: () => number[];
  /** Where dev servers of this computer listen. Tests use another address than their own. */
  loopback?: string[];
  tailnetName: () => string | undefined;
  /** Where the network modes listen. Tests stay on loopback. */
  bind?: { lan: string; tailnet?: string; port: number };
};

const everywhere = { lan: "0.0.0.0", port: 4780 };
const SMALL_BODY = 4096;
export const protocolHeader = "w-code";

/** The session a WebSocket carries. A browser cannot set its headers, and a URL ends up in logs. */
export function socketToken(request: Request) {
  const [protocol, token] = (request.headers.get("sec-websocket-protocol") ?? "")
    .split(",")
    .map((item) => item.trim());
  return protocol === protocolHeader ? token : undefined;
}
export const refusal = (error: unknown) =>
  error instanceof Refused
    ? new Response(error.message, { status: error.status })
    : new Response(error instanceof Error ? error.message : "Bad request", {
        status: error instanceof UnknownPage ? 409 : 400,
      });

/** Reads a body no one has signed in for. */
export async function smallText(request: Request, limit = SMALL_BODY) {
  let text = "";
  const decoder = new TextDecoder();
  for await (const chunk of request.body ?? []) {
    text += decoder.decode(chunk as Uint8Array, { stream: true });
    if (text.length > limit) throw new Refused(403, "This request is too large.");
  }
  return text;
}
export async function smallJson(request: Request, limit?: number): Promise<Record<string, unknown>> {
  const value: unknown = JSON.parse(await smallText(request, limit));
  if (!value || typeof value !== "object" || Array.isArray(value)) throw Error("Bad request");
  return value as Record<string, unknown>;
}

/**
 * The way in for everything but this computer's own window. It listens on loopback once it is
 * needed, and on the network only in the mode the user chose. See "Remote access" in
 * docs/architecture.md for the rules.
 */
const makeGateway = Effect.fn("Gateway.make")(function* (
  deps: Omit<GatewayDeps, "store">,
  guests?: GuestShare["Service"],
) {
  const devices = yield* PairedDevices;
  const { store } = devices;
  const { bind = everywhere as NonNullable<GatewayDeps["bind"]> } = deps;
  const lifetime = yield* Effect.scope;
  const changes = yield* Semaphore.make(1);
  let servers: Bun.Server<SocketData>[] = [];
  let closed = false;
  let changing = false;
  let mode: NetworkMode = "off";
  let problem: string | undefined;
  let retry: Fiber.Fiber<void> | undefined;
  const sockets = new Map<string, Set<ServerWebSocket<SocketData>>>();
  const streams = new Map<string, Set<() => void>>();

  /** Whether a browser sent this from a page of another origin. */
  function isForeign(request: Request, host: string) {
    const origin = request.headers.get("origin");
    const site = request.headers.get("sec-fetch-site");
    // WebView2 can leave the origin out of a page's own request, and then has fetch metadata.
    if (origin === null || origin === "null") return site !== "same-origin" && (site ?? origin) !== null;
    return origin !== "http://" + host && origin !== "https://" + host;
  }
  /** Ends a stream when its device is revoked. */
  function tracked(response: Response, device: Device) {
    const type = response.headers.get("content-type") ?? "";
    if (!response.body || !["application/x-ndjson", "application/octet-stream"].includes(type))
      return response;
    const reader = response.body.getReader();
    const open = streams.get(device.id) ?? new Set();
    streams.set(device.id, open);
    let end = () => {};
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        end = () => {
          open.delete(end);
          void reader.cancel().catch(() => {});
          try {
            controller.close();
          } catch {
            // It already ended.
          }
        };
        open.add(end);
      },
      async pull(controller) {
        const { done, value } = await reader.read();
        if (!done) return controller.enqueue(value);
        end();
      },
      cancel: () => end(),
    });
    return new Response(body, { headers: response.headers });
  }
  const openPort = Effect.fn("Gateway.openPort")(function* (
    request: Request,
    port: number,
    accept: Upgrade,
  ) {
    const allowed = () => {
      if (!store.settings().devServers)
        throw new Refused(403, "That computer does not share its dev servers.");
    };
    yield* attempt(allowed);
    if ([...deps.ownPorts(), ...servers.map((server) => server.port)].includes(port))
      return yield* Effect.fail(new Refused(403, "This is W Code's own port."));
    const socket = yield* dialLocalEffect(port, deps.loopback);
    if (!socket) return yield* Effect.fail(new Refused(404, "Nothing listens on this port."));
    return yield* attempt(() => {
      let accepted = false;
      try {
        allowed();
        accepted = accept(request, { local: { socket } }, { "sec-websocket-protocol": protocolHeader });
        if (!accepted) return new Response(null, { status: 400 });
      } finally {
        if (!accepted) socket.destroy();
      }
    });
  });
  const handle = Effect.fn("Gateway.request")(function* (
    request: Request,
    server: Bun.Server<SocketData>,
  ) {
    const peer = server.requestIP(request)?.address ?? "";
    if (!mayConnect(mode, peer)) return new Response(null, { status: 403 });
    const host = request.headers.get("host") ?? "";
    if (!isOwnHost(host, ownNames(deps.tailnetName()))) return new Response(null, { status: 403 });
    const path = new URL(request.url).pathname;
    const outside = deps.outside?.(request, path, peer);
    if (outside) {
      server.timeout(request, 0);
      return yield* waitFor(() => outside);
    }
    if (request.headers.get("upgrade")?.toLowerCase() === "websocket") {
      if (isForeign(request, host)) return yield* Effect.fail(new Refused(403, "Wrong origin"));
      const device = yield* devices.authenticate(socketToken(request));
      const accept: Upgrade = (request, data, headers) =>
        server.upgrade(request, { data: { ...data, device: device.id }, headers });
      const port = tunnelPort(path);
      if (
        device.scopes &&
        ((path === "/api/terminal" && !device.scopes.includes("terminal")) ||
          ((port || path === "/api/browser") && !device.scopes.includes("preview")))
      )
        return yield* Effect.fail(new Refused(403, "This session does not have permission."));
      if (port) return yield* openPort(request, port, accept);
      if (deps.upgrade(request, path, device, accept)) return;
      return new Response(null, { status: 404 });
    }
    if (request.method === "GET") {
      if (path !== "/.well-known/w-code-bun")
        return yield* waitFor(() => deps.asset(path, host, request));
      const { id, label, publicKey: key } = store;
      return Response.json({ id, label, key, protocol: 1 } satisfies HostDescriptor);
    }
    if (request.method !== "POST" || isForeign(request, host))
      return yield* Effect.fail(new Refused(403, "Wrong origin"));
    if (path === "/pair") {
      const body = yield* waitFor(() => smallJson(request));
      server.timeout(request, 0);
      const reply = yield* devices.pair(body, peer, request.signal);
      return Response.json({
        ...reply,
        host: { id: store.id, label: store.label },
      } satisfies PairReply);
    }
    if (guests && path.startsWith("/guest/")) return yield* guests.answer(request, path, peer);
    const guest = deps.guest?.(request, path, peer);
    if (guest) return yield* waitFor(() => guest);
    const device = yield* devices.authenticate(
      /^Bearer (.+)$/.exec(request.headers.get("authorization") ?? "")?.[1],
    );
    if (path === "/session")
      return Response.json({
        device,
        host: { id: store.id, label: store.label },
      } satisfies Omit<PairReply, "token">);
    if (path === "/sign-out") {
      yield* devices.revoke(device.id);
      disconnect(device.id);
      return Response.json(true);
    }
    if (!path.startsWith("/api/")) return new Response(null, { status: 404 });
    server.timeout(request, 0);
    const response = yield* Effect.tryPromise({
      try: () => deps.call(path.slice(5), request, device),
      catch: (cause) => (cause instanceof UnknownPage ? cause : RemoteError.from(cause)),
    });
    return tracked(response, device);
  });
  function disconnect(device: string) {
    for (const end of [...(streams.get(device) ?? [])]) end();
    for (const socket of [...(sockets.get(device) ?? [])]) socket.close(4001, "Access revoked");
    deps.left(device);
  }
  function listen(hostname: string, port: number) {
    const { websocket } = deps;
    return Bun.serve<SocketData>({
      hostname,
      port,
      maxRequestBodySize: 32 * 1024 * 1024,
      websocket: {
        ...websocket,
        open(ws) {
          const key = ws.data.device!;
          if (!sockets.has(key)) sockets.set(key, new Set());
          sockets.get(key)!.add(ws);
          // Revoked between the check and this event.
          if (!store.devices().some((device) => device.id === key)) return ws.close(4001);
          const { local } = ws.data;
          if (local) local.pipe = servePort(local.socket, ws);
          else void websocket.open?.(ws);
        },
        message(ws, message) {
          const { local } = ws.data;
          if (local) local.pipe?.message(message);
          else void websocket.message?.(ws, message);
        },
        close(ws, code, reason) {
          const open = sockets.get(ws.data.device!);
          open?.delete(ws);
          if (!open?.size) sockets.delete(ws.data.device!);
          const { local } = ws.data;
          if (!local) return void websocket.close?.(ws, code, reason);
          if (local.pipe) local.pipe.closed();
          else local.socket.destroy();
        },
      },
      fetch: (request, server) => run(handle(request, server)).catch(refusal),
    });
  }
  const stop = Effect.gen(function* () {
    if (retry) yield* Fiber.interrupt(retry);
    retry = undefined;
    const stopping = servers;
    servers = [];
    for (const open of streams.values()) for (const end of [...open]) end();
    streams.clear();
    yield* Effect.forEach(stopping, (server) => Effect.promise(() => server.stop(true)), {
      concurrency: "unbounded",
      discard: true,
    });
  });
  yield* Effect.addFinalizer(() => changes.withPermit(stop));
  const run = yield* FiberSet.makeRuntimePromise();
  // Fence synchronous ensure calls before waiting for requests or a rebind to drain.
  yield* Effect.addFinalizer(() =>
    Effect.sync(() => {
      closed = true;
    }),
  );
  function open(next: NetworkMode) {
    if (closed) throw new RemoteError({ message: "W Code is closing." });
    mode = next;
    problem = undefined;
    // A port of its own the first time, then the same one, so paired devices find it again.
    const saved = store.settings().port;
    const first = next === "lan" ? bind.lan : "127.0.0.1";
    let server: Bun.Server<SocketData> | undefined;
    for (const port of saved ? [saved] : [bind.port, 0]) {
      try {
        server = listen(first, port);
        break;
      } catch {
        // Taken.
      }
    }
    if (!server) {
      problem = `Port ${saved} is used by another program. Close it, or change the port with: w-code network --port <number>`;
      // SSH and the relay ask for the port each time, so they do without the saved one.
      server = listen("127.0.0.1", 0);
    }
    servers = [server];
    if (!saved && !problem) store.save({ port: server.port! });
  }
  /** Tailscale can start after the host, for example at sign-in. */
  function joinTailnet() {
    const tailnet = bind.tailnet ?? addresses().tailnet;
    try {
      if (!tailnet) throw Error();
      servers.push(listen(tailnet, servers[0].port!));
      problem = undefined;
      return true;
    } catch {
      problem = tailnet
        ? "The Tailscale address could not be opened on this port."
        : "Tailscale is not connected. Access starts once it is.";
      return false;
    }
  }
  return {
    get running() {
      return servers.length > 0;
    },
    get port() {
      return servers[0]?.port ?? 0;
    },
    get problem() {
      return problem;
    },
    /** Starts the loopback listener when none runs. SSH, WSL, Tailscale Serve and the relay use it. */
    ensure() {
      if (closed || changing) throw new RemoteError({ message: "The gateway is stopping." });
      if (!servers.length) open("off");
      return servers[0].port!;
    },
    /** Opens the gateway the way `next` says. "off" keeps loopback only while something needs it. */
    set: (next: NetworkMode, needed: boolean) =>
      changes.withPermit(
        Effect.gen(function* () {
          if (closed) return;
          changing = true;
          yield* Effect.uninterruptible(stop);
          if (closed) return;
          if (next === "off" && !needed) {
            mode = "off";
            problem = undefined;
            return;
          }
          yield* attempt(() => open(next));
          if (next === "tailnet" && !joinTailnet()) {
            retry = yield* Effect.forkIn(
              Effect.gen(function* () {
                do {
                  yield* Effect.sleep(30_000);
                } while (!joinTailnet());
              }),
              lifetime,
            );
          }
        }).pipe(
          Effect.ensuring(
            Effect.sync(() => {
              changing = false;
            }),
          ),
        ),
      ),
    endpoints(tailnetName: string | undefined, serve: boolean): Endpoint[] {
      if (!servers.length || mode === "off")
        return serve && tailnetName ? [{ url: "https://" + tailnetName, kind: "https" }] : [];
      const own = addresses();
      const tailnet = bind.tailnet ?? own.tailnet;
      // A test that stays on loopback names that address.
      const lan = bind.lan === "0.0.0.0" ? own.lan : [bind.lan];
      const at = (address: string, kind: Endpoint["kind"]) => ({
        url: `http://${address}:${servers[0].port}`,
        kind,
      });
      return [
        ...(serve && tailnetName ? [{ url: "https://" + tailnetName, kind: "https" as const }] : []),
        ...(tailnet && (mode === "lan" || servers.length > 1) ? [at(tailnet, "tailnet")] : []),
        ...(mode === "lan" ? lan.map((address) => at(address, "lan")) : []),
      ];
    },
    online: (device: string) => sockets.has(device) || !!streams.get(device)?.size,
    disconnect,
    /** Has every device load its page again, and ends what it had of this computer's dev servers. */
    reload() {
      for (const socket of [...sockets.values()].flatMap((open) => [...open])) {
        const { page, local, service } = socket.data;
        if (page !== undefined) socket.close(4002, "Reload");
        else if (local || service === "browser") socket.close(1008, "Turned off");
      }
    },
  };
});

export class GatewayService extends Context.Service<
  GatewayService,
  Effect.Success<ReturnType<typeof makeGateway>>
>()("@w-code/remote/Gateway") {
  static layer(deps: Omit<GatewayDeps, "store">, guests?: GuestShare["Service"]) {
    return Layer.effect(GatewayService, makeGateway(deps, guests));
  }
}

export function createGateway({ store, ...deps }: GatewayDeps) {
  const lifetime = Scope.makeUnsafe();
  const layer = GatewayService.layer(deps).pipe(Layer.provide(PairedDevices.fromStore(store)));
  const gateway = Context.get(Effect.runSync(Layer.buildWithScope(layer, lifetime)), GatewayService);
  return {
    ...gateway,
    get running() {
      return gateway.running;
    },
    get port() {
      return gateway.port;
    },
    get problem() {
      return gateway.problem;
    },
    set: (next: NetworkMode, needed: boolean) => Effect.runPromise(gateway.set(next, needed)),
    stop: () => Effect.runPromise(Scope.close(lifetime, Exit.void)),
  };
}
export type Gateway = ReturnType<typeof createGateway>;
