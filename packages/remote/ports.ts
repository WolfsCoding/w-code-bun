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
  const { promise, resolve, reject } = Promise.withResolvers<Socket>();
  const socket = connect({ host, port, allowHalfOpen: true });
  const late = setTimeout(() => socket.destroy(Error("Too late")), PATIENCE);
  socket.once("connect", () => {
    clearTimeout(late);
    socket.pause();
    resolve(socket);
  });
  // It stays, since an error nobody hears would end the app.
  socket.on("error", reject);
  socket.once("close", () => clearTimeout(late));
  return promise;
}
export const tunnelPort = (path: string) => {
  const port = Number(/^\/tunnel\/(\d{1,5})$/.exec(path)?.[1]);
  return port >= 1 && port <= 65535 ? port : undefined;
};
/**
 * The host's end: connects to a port of this computer, or returns nothing when none listens there.
 * Dev servers often listen on ::1 only, and Windows takes two seconds to refuse the first address.
 */
export async function dialLocal(port: number, loopback = ["127.0.0.1", "::1"]) {
  let found: Socket | undefined;
  const tries = loopback.map(async (host, i) => {
    if (i) await Bun.sleep(100 * i);
    if (found) throw Error("Not needed");
    const socket = await dial(host, port);
    if (found) socket.destroy();
    return (found ??= socket);
  });
  return Promise.any(tries).catch(() => undefined);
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

async function listen(port: number, accept: (socket: Socket) => void) {
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, accept);
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once("error", reject);
  server.listen(port, "127.0.0.1", resolve);
  await promise;
  return { server, port: (server.address() as { port: number }).port };
}
/**
 * Whether something here answers at `localhost` with this port already. A listener on every
 * address or on ::1 does not stop another one on 127.0.0.1, and one of the two would be hidden.
 */
async function taken(port: number) {
  const answers = ["127.0.0.1", "::1"].map(async (host) => {
    const socket = await dial(host, port);
    socket.destroy();
    return true;
  });
  // Windows takes two seconds to refuse, and a listener on this computer answers at once.
  return Promise.race([Promise.any(answers).catch(() => false), Bun.sleep(300).then(() => false)]);
}

type Way = { address: string; token: string };
/** Ports of other machines that this computer has as its own. They last until the app closes. */
export function portForwards(way: (machine: string) => Promise<Way>) {
  const open = new Map<string, Forward & { stop: () => void }>();
  const starting = new Map<string, Promise<void>>();
  const ways = new Map<string, { way: Promise<Way>; until: number }>();
  const keyOf = (machine: string, port: number) => machine + " " + port;
  function wayTo(machine: string) {
    const known = ways.get(machine);
    if (known && known.until > Date.now()) return known.way;
    const found = way(machine);
    ways.set(machine, { way: found, until: Date.now() + FRESH });
    return found;
  }
  /**
   * Whether the machine's ports are this computer's own, as in WSL with mirrored networking. A
   * forward there would lead back to itself.
   */
  async function sameLoopback(way: Way) {
    const probe = await listen(0, (socket) => void socket.destroy());
    const ws = openTunnel(way, probe.port);
    const { promise, resolve } = Promise.withResolvers<boolean>();
    ws.onopen = () => resolve(true);
    ws.onclose = () => resolve(false);
    try {
      return await promise;
    } finally {
      ws.close();
      probe.server.close();
    }
  }
  async function start(machine: string, port: number) {
    ways.delete(machine);
    if (await sameLoopback(await wayTo(machine)))
      throw Error(`This machine shares its ports with this computer. Open localhost:${port} here.`);
    const sockets = new Set<Socket>();
    const accept = (socket: Socket) => {
      socket.on("error", () => {});
      if (sockets.size >= MAX_CONNECTIONS) return void socket.destroy();
      sockets.add(socket);
      socket.on("close", () => sockets.delete(socket));
      wayTo(machine).then(
        (way) => carry(socket, way, port),
        () => socket.resetAndDestroy(),
      );
    };
    // The same port, so the addresses a page writes down work here too.
    const { server, port: local } = (await taken(port))
      ? await listen(0, accept)
      : await listen(port, accept).catch(() => listen(0, accept));
    open.set(keyOf(machine, port), {
      machine,
      port,
      local,
      stop() {
        server.close();
        for (const socket of sockets) socket.destroy();
      },
    });
  }
  function stop(machine: string, port: number) {
    const key = keyOf(machine, port);
    open.get(key)?.stop();
    open.delete(key);
  }
  return {
    list: (): Forward[] =>
      [...open.values()].map(({ machine, port, local }) => ({ machine, port, local })),
    async start(machine: string, port: number) {
      if (!Number.isInteger(port) || port < 1 || port > 65535)
        throw Error("Type a port from 1 to 65535.");
      const key = keyOf(machine, port);
      if (open.has(key)) return;
      const running = starting.get(key) ?? start(machine, port).finally(() => starting.delete(key));
      starting.set(key, running);
      await running;
    },
    stop,
    /** Ends every forward of a machine, or all of them. */
    end(machine?: string) {
      for (const forward of [...open.values()])
        if (machine === undefined || forward.machine === machine) stop(forward.machine, forward.port);
      if (machine === undefined) ways.clear();
      else ways.delete(machine);
    },
  };
}
