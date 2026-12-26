import { Context, Effect, Exit, Fiber, FiberSet, Layer, Scope } from "effect";
import { attempt, type Refused, RemoteError, waitFor } from "./store";
import type { ServerWebSocket } from "bun";
import { connect, createServer, type Socket } from "node:net";
import type { SocketData } from "./gateway";
import type { Forward } from "./types";

/*
 * One TCP connection to a local port of a machine, inside one WebSocket at `/tunnel/<port>` of its
 * gateway. Binary messages are the connection's bytes. A text message says how many of them the
 * other end passed on, or "end" after the last ones.
 */

/** What one end may send before the other said it passed it on. */
const WINDOW = 1024 * 1024;
const MAX_CONNECTIONS = 64;
const PATIENCE = 10_000;
/** How long an answer about a machine holds, so a page that keeps trying does not dial it each time. */
const FRESH = 10_000;

type Wire = { send: (message: Uint8Array | string) => void; close: () => void };
function pipe(socket: Socket, wire: Wire) {
  let ahead = 0;
  let owed = 0;
  let sent = false;
  let received = false;
  const finish = () => {
    if (sent && received) wire.close();
  };
  socket.on("data", (bytes: Buffer) => {
    wire.send(bytes);
    ahead += bytes.length;
    if (ahead >= WINDOW) socket.pause();
  });
  socket.on("end", () => {
    sent = true;
    wire.send("end");
    finish();
  });
  socket.on("error", () => wire.close());
  socket.on("close", () => wire.close());
  socket.resume();
  return {
    message(data: string | Uint8Array) {
      if (typeof data !== "string") {
        owed += data.length;
        if (received || owed > WINDOW * 2) return wire.close();
        socket.write(data, () => {
          owed -= data.length;
          wire.send(String(data.length));
        });
      } else if (data === "end") {
        received = true;
        socket.end();
        finish();
      } else {
        ahead -= Number(data);
        // Not a number, or more than was sent: that is not W Code.
        if (!(ahead >= 0)) wire.close();
        else if (ahead < WINDOW) socket.resume();
      }
    },
    /** The WebSocket is gone. A reset tells the program at this end that something is missing. */
    closed() {
      if (sent && received) socket.end();
      else socket.resetAndDestroy();
    },
  };
}

function dial(host: string, port: number) {
  return Effect.callback<Socket, RemoteError | Refused>((resume) => {
    const socket = connect({ host, port, allowHalfOpen: true });
    const late = setTimeout(() => socket.destroy(Error("Too late")), PATIENCE);
    socket.once("connect", () => {
      clearTimeout(late);
      socket.pause();
      resume(Effect.succeed(socket));
    });
    socket.on("error", (error) => resume(Effect.fail(RemoteError.from(error))));
    socket.once("close", () => clearTimeout(late));
    return Effect.sync(() => {
      clearTimeout(late);
      socket.destroy();
    });
  });
}
export const tunnelPort = (path: string) => {
  const port = Number(/^\/tunnel\/(\d{1,5})$/.exec(path)?.[1]);
  return port >= 1 && port <= 65535 ? port : undefined;
};
/**
 * The host's end: connects to a port of this computer, or returns nothing when none listens there.
 * Dev servers often listen on ::1 only, and Windows takes two seconds to refuse the first address.
 */
export function dialLocalEffect(port: number, loopback = ["127.0.0.1", "::1"]) {
  if (!loopback.length) return Effect.succeed(undefined);
  return Effect.raceAll(
    loopback.map((host, i) =>
      i ? Effect.andThen(Effect.sleep(100 * i), dial(host, port)) : dial(host, port),
    ),
  ).pipe(Effect.catch(() => Effect.succeed(undefined)));
}
export function dialLocal(port: number, loopback?: string[]) {
  return Effect.runPromise(dialLocalEffect(port, loopback));
}
export function servePort(socket: Socket, ws: ServerWebSocket<SocketData>) {
  if (socket.destroyed) ws.close();
  return pipe(socket, { send: (message) => void ws.send(message), close: () => ws.close() });
}
export type ServedPort = ReturnType<typeof servePort>;

/** The other end: leads a connection on this computer to a port of the machine. */
function openTunnel({ address, token }: Way, port: number) {
  const ws = new WebSocket(address.replace(/^http/, "ws") + "/tunnel/" + port, ["w-code", token]);
  ws.binaryType = "arraybuffer";
  const late = setTimeout(() => ws.close(), PATIENCE);
  const settled = () => clearTimeout(late);
  ws.addEventListener("open", settled);
  ws.addEventListener("close", settled);
  return ws;
}
function carry(socket: Socket, way: Way, port: number) {
  const ws = openTunnel(way, port);
  let through: ReturnType<typeof pipe> | undefined;
  socket.once("close", () => ws.close());
  ws.onopen = () => {
    through = pipe(socket, {
      send: (message) => {
        if (ws.readyState === WebSocket.OPEN) ws.send(message as Uint8Array<ArrayBuffer>);
      },
      close: () => ws.close(),
    });
  };
  ws.onmessage = ({ data }) =>
    through?.message(typeof data === "string" ? data : new Uint8Array(data as ArrayBuffer));
  ws.onclose = () => {
    if (through) through.closed();
    else socket.resetAndDestroy();
  };
}

function listen(port: number, accept: (socket: Socket) => void) {
  return Effect.acquireRelease(
    Effect.callback<{ server: ReturnType<typeof createServer>; port: number }, RemoteError | Refused>(
      (resume) => {
        const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, accept);
        server.once("error", (error) => resume(Effect.fail(RemoteError.from(error))));
        server.listen(port, "127.0.0.1", () =>
          resume(Effect.succeed({ server, port: (server.address() as { port: number }).port })),
        );
      },
    ),
    ({ server }) =>
      Effect.sync(() => {
        server.close();
      }),
  );
}

/** A wildcard or IPv6 listener can hide a new listener on IPv4. */
function taken(port: number) {
  const answers = Effect.raceAll(
    ["127.0.0.1", "::1"].map((host) =>
      dial(host, port).pipe(
        Effect.map((socket) => {
          socket.destroy();
          return true;
        }),
      ),
    ),
  ).pipe(Effect.catch(() => Effect.succeed(false)));
  // Windows takes two seconds to refuse, and a listener on this computer answers at once.
  return Effect.raceFirst(answers, Effect.as(Effect.sleep(300), false));
}

type Way = { address: string; token: string };
type PortError = RemoteError | Refused;
type ResolveWay = (machine: string) => Effect.Effect<Way, PortError>;

/** Detect mirrored WSL networking before opening a forward that would lead back to itself. */
const sameLoopback = Effect.fn("PortForwards.sameLoopback")(function* (way: Way) {
  const probe = yield* listen(0, (socket) => void socket.destroy());
  const ws = yield* Effect.acquireRelease(
    attempt(() => openTunnel(way, probe.port)),
    (ws) => Effect.sync(() => ws.close()),
  );
  return yield* Effect.callback<boolean>((resume) => {
    ws.onopen = () => resume(Effect.succeed(true));
    ws.onclose = () => resume(Effect.succeed(false));
  });
}, Effect.scoped);

const makeForwards = Effect.fn("PortForwards.make")(function* (way: ResolveWay) {
  const lifetime = yield* Effect.scope;
  const run = yield* FiberSet.makeRuntimePromise();
  const open = new Map<
    string,
    { machine: string; scope: Scope.Closeable; ready: Effect.Effect<void, PortError>; forward?: Forward }
  >();
  const ways = new Map<string, { way: Effect.Effect<Way, PortError>; until: number }>();
  const keyOf = (machine: string, port: number) => machine + " " + port;
  const wayTo = Effect.fn("PortForwards.wayTo")(function* (machine: string) {
    const known = ways.get(machine);
    if (known && known.until > Date.now()) return yield* known.way;
    const found = yield* Effect.cached(way(machine));
    ways.set(machine, { way: found, until: Date.now() + FRESH });
    return yield* found;
  });
  const bind = Effect.fn("PortForwards.bind")(function* (machine: string, port: number) {
    ways.delete(machine);
    if (yield* sameLoopback(yield* wayTo(machine)))
      return yield* Effect.fail(
        new RemoteError({
          message: `This machine shares its ports with this computer. Open localhost:${port} here.`,
        }),
      );
    const sockets = new Set<Socket>();
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        for (const socket of sockets) socket.destroy();
      }),
    );
    const accept = (socket: Socket) => {
      socket.on("error", () => {});
      if (sockets.size >= MAX_CONNECTIONS) return void socket.destroy();
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      run(wayTo(machine)).then(
        (way) => {
          if (!socket.destroyed) carry(socket, way, port);
        },
        () => socket.resetAndDestroy(),
      );
    };
    const { port: local } = (yield* taken(port))
      ? yield* listen(0, accept)
      : yield* listen(port, accept).pipe(Effect.catch(() => listen(0, accept)));
    return { machine, port, local };
  });
  const stop = Effect.fn("PortForwards.stop")(function* (machine: string, port: number) {
    const key = keyOf(machine, port);
    const entry = open.get(key);
    open.delete(key);
    if (entry) yield* Scope.close(entry.scope, Exit.void);
  });
  return {
    list: () => [...open.values()].flatMap(({ forward }) => (forward ? [forward] : [])),
    start: Effect.fn("PortForwards.start")(function* (machine: string, port: number) {
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        return yield* Effect.fail(new RemoteError({ message: "Type a port from 1 to 65535." }));
      const key = keyOf(machine, port);
      const known = open.get(key);
      if (known) return yield* known.ready;
      const scope = yield* Scope.fork(lifetime);
      const fiber = yield* Effect.forkIn(bind(machine, port).pipe(Scope.provide(scope)), scope);
      const ready = Fiber.join(fiber).pipe(
        Effect.tap((forward) =>
          Effect.sync(() => {
            const entry = open.get(key);
            if (entry?.scope === scope) entry.forward = forward;
          }),
        ),
        Effect.asVoid,
        Effect.onError(() =>
          Effect.gen(function* () {
            if (open.get(key)?.scope === scope) open.delete(key);
            yield* Scope.close(scope, Exit.void);
          }),
        ),
      );
      open.set(key, { machine, scope, ready });
      yield* ready;
    }),
    stop,
    end: Effect.fn("PortForwards.end")(function* (machine?: string) {
      for (const [key, entry] of [...open]) {
        if (machine !== undefined && entry.machine !== machine) continue;
        open.delete(key);
        yield* Scope.close(entry.scope, Exit.void);
      }
      if (machine === undefined) ways.clear();
      else ways.delete(machine);
    }),
  };
});

export class PortForwards extends Context.Service<
  PortForwards,
  Effect.Success<ReturnType<typeof makeForwards>>
>()("@w-code/remote/PortForwards") {
  static layer(way: ResolveWay) {
    return Layer.effect(PortForwards, makeForwards(way));
  }
}

export function portForwards(way: (machine: string) => Promise<Way>) {
  const scope = Scope.makeUnsafe();
  const service = Effect.runSync(
    makeForwards((machine) => waitFor(() => way(machine))).pipe(Scope.provide(scope)),
  );
  return {
    list: service.list,
    start: (machine: string, port: number) => Effect.runPromise(service.start(machine, port)),
    stop: (machine: string, port: number) => {
      void Effect.runPromise(service.stop(machine, port));
    },
    end: (machine?: string) => {
      void Effect.runPromise(service.end(machine));
    },
  };
}
