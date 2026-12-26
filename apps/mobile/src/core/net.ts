import * as Stream from "effect/Stream";
import { networkError } from "./gateway";
import type { Address } from "./link";
import { overRelay } from "./relay";

export type Answer = {
  status: number;
  text: () => Promise<string>;
  /** The body line by line, as it arrives. */
  lines: () => AsyncGenerator<string>;
};
export type Request = {
  path: string;
  method?: "GET" | "POST";
  headers?: Record<string, string>;
  body?: string | Uint8Array<ArrayBuffer>;
  signal?: AbortSignal;
};
export type Events = {
  open: () => void;
  message: (data: string | Uint8Array) => void;
  close: (code: number, reason?: string) => void;
};
/** Nothing can be sent before it is open, and what is sent after it closed gets lost. */
export type Socket = { send: (text: string) => void; close: () => void };
/** The way to one computer's gateway. The phone's own network, or a relay. */
export type Net = {
  request: (request: Request) => Promise<Answer>;
  /** Opens a socket. It tells nothing more once this side closed it. */
  listen: (path: string, protocols: string[], events: Events) => Socket;
};
export type Platform = {
  fetch: (url: string, init: RequestInit) => Promise<Response>;
  WebSocket: typeof WebSocket;
};

export async function* linesOf(chunks: AsyncIterable<Uint8Array>) {
  const decoder = new TextDecoder();
  let rest = "";
  for await (const chunk of chunks) {
    const parts = (rest + decoder.decode(chunk, { stream: true })).split("\n");
    rest = parts.pop()!;
    yield* parts;
  }
  if (rest) yield rest;
}

function overHttp(base: string, { fetch, WebSocket }: Platform): Net {
  return {
    async request({ path, method = "POST", headers, body, signal }) {
      // A redirect would carry the session to an address nobody checked.
      const response = await fetch(base + path, { method, headers, body, signal, redirect: "error" });
      return {
        status: response.status,
        text: () => response.text(),
        lines: () =>
          linesOf(
            Stream.toAsyncIterable(
              Stream.fromReadableStream({
                evaluate: () => response.body!,
                onError: networkError,
              }),
            ),
          ),
      };
    },
    listen(path, protocols, { open, message, close }) {
      const socket = new WebSocket(base.replace(/^http/, "ws") + path, protocols);
      socket.binaryType = "arraybuffer";
      socket.onopen = open;
      socket.onmessage = ({ data }: MessageEvent<string | ArrayBuffer>) =>
        message(typeof data === "string" ? data : new Uint8Array(data));
      let closed = false;
      function detach() {
        closed = true;
        socket.onopen = socket.onmessage = socket.onclose = null;
      }
      socket.onclose = ({ code, reason }) => {
        detach();
        close(code ?? 1006, reason);
      };
      return {
        send: (text) => {
          if (!closed) socket.send(text);
        },
        close() {
          if (closed) return;
          detach();
          socket.close();
        },
      };
    },
  };
}
export const reach = (address: Address, platform: Platform): Net =>
  address.relayKey
    ? overRelay(address.url, address.relayKey, platform.WebSocket)
    : overHttp(address.url, platform);
