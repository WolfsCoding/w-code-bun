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
export type Events = { open: () => void; message: () => void; close: (code: number) => void };
/** The way to one computer's gateway. The phone's own network, or a relay. */
export type Net = {
  request: (request: Request) => Promise<Answer>;
  /** Opens a socket that only ever says that something happened. */
  listen: (path: string, protocols: string[], events: Events) => { close: () => void };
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
async function* chunksOf(body: ReadableStream<Uint8Array>) {
  const reader = body.getReader();
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) return;
      yield value;
    }
  } finally {
    void reader.cancel().catch(() => {});
  }
}

function overHttp(base: string, { fetch, WebSocket }: Platform): Net {
  return {
    async request({ path, method = "POST", headers, body, signal }) {
      // A redirect would carry the session to an address nobody checked.
      const response = await fetch(base + path, { method, headers, body, signal, redirect: "error" });
      return {
        status: response.status,
        text: () => response.text(),
        lines: () => linesOf(chunksOf(response.body!)),
      };
    },
    listen(path, protocols, { open, message, close }) {
      const socket = new WebSocket(base.replace(/^http/, "ws") + path, protocols);
      socket.onopen = open;
      socket.onmessage = message;
      socket.onclose = ({ code }) => close(code ?? 1006);
      return {
        close() {
          socket.onopen = socket.onmessage = socket.onclose = null;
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
