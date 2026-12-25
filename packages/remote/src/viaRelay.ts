import { connect, createServer, type Socket } from "node:net";
import { HEARTBEAT, register, type Challenge } from "./relay";
import { clientTunnel, hostTunnel, isKey, type Identity, type Tunnel } from "./tunnel";
import type { RelayState } from "./types";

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
  send: (bytes: Uint8Array) => {
    if (ws.readyState === WebSocket.OPEN) ws.send(bytes);
  },
  close: () => ws.close(),
});

/** Keeps this host registered at a relay, and leads everyone who comes to its gateway. */
export function joinRelay(
  { url, key }: { url: string; key: string },
  identity: Identity,
  gatewayPort: () => number,
) {
  let state: RelayState = { url, state: "connecting" };
  let control: WebSocket | undefined;
  let retry: Timer | undefined;
  let wait = 1000;
  let closed = false;
  const streams = new Set<WebSocket>();
  const settled = Promise.withResolvers<RelayState>();
  function become(next: Omit<RelayState, "url">) {
    state = { url, ...next };
    if (next.state !== "connecting") settled.resolve(state);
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
  function open() {
    const ws = (control = socketAt(url, "/host"));
    let answered = false;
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
        };
        if (message.challenge && isKey(message.key) && !answered) {
          answered = true;
          ws.send(JSON.stringify(register(message as Challenge, identity, key)));
        } else if (message.ready) {
          clearTimeout(late);
          late = setTimeout(() => ws.close(), HEARTBEAT * 2.5);
          wait = 1000;
          become({ state: "online", ...(message.guests && { guests: true }) });
        } else if (state.state === "online" && /^[\w-]{32}$/.test(message.open ?? ""))
          accept(message.open!);
      } catch {
        ws.close();
      }
    };
    ws.onclose = ({ code }) => {
      clearTimeout(late);
      if (closed || control !== ws) return;
      const error =
        code === 4003
          ? "The relay refused this computer. Check the access key."
          : code === 4000
            ? "Another W Code with this profile's key took this place."
            : "The relay does not answer. Trying again.";
      become({ state: "failed", error });
      // Two copies of one profile would otherwise push each other out all the time.
      if (code === 4000) wait = 60_000;
      retry = setTimeout(open, wait);
      wait = Math.min(wait * 2, 60_000);
    };
  }
  open();
  return {
    get state() {
      return state;
    },
    /** The first answer: it works, or why not. */
    settled: settled.promise,
    close() {
      closed = true;
      clearTimeout(retry);
      control?.close();
      for (const ws of streams) ws.close();
      settled.resolve(state);
    },
  };
}

/** A loopback port in front of a host behind a relay, as `ssh -L` gives one. */
export async function relayForward(relay: string, host: string) {
  const sockets = new Set<Socket>();
  const server = createServer({ allowHalfOpen: true, pauseOnConnect: true }, (socket) => {
    sockets.add(socket);
    socket.on("close", () => sockets.delete(socket));
    socket.on("error", () => {});
    const ws = socketAt(relay, "/connect/" + host);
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
  const { promise, resolve, reject } = Promise.withResolvers<void>();
  server.once("error", reject);
  server.listen(0, "127.0.0.1", resolve);
  await promise;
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
}
