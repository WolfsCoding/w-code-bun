import { stopProcess } from "@w-code/agents/process";
import { appMime } from "./app";
import type { ReadyServer } from ".";

type Message = {
  id?: number | string;
  method?: string;
  result?: Record<string, unknown>;
  error?: { message?: string };
};
type Channel = {
  send: (message: object, signal?: AbortSignal) => Promise<unknown>;
  close: () => void;
  started?: (version: string) => void;
};
const maxMessage = 16 * 1024 * 1024;

/** Reads complete lines. A server that never ends one cannot fill the memory. */
async function lines(body: ReadableStream<Uint8Array>, line: (text: string) => void) {
  const decoder = new TextDecoder();
  let buffer = "";
  for await (const chunk of body) {
    buffer += decoder.decode(chunk, { stream: true });
    const parts = buffer.split("\n");
    buffer = parts.pop()!;
    parts.forEach(line);
    if (buffer.length > maxMessage) throw Error("The server sent too much.");
  }
  line(buffer + decoder.decode());
}

function stdio(
  { command, args, env }: Extract<ReadyServer["transport"], { type: "stdio" }>,
  cwd: string,
  receive: (text: string) => void,
  ended: () => void,
): Channel {
  const file = Bun.which(command);
  if (!file) throw Error(`${command} was not found.`);
  const child = Bun.spawn([file, ...args], {
    cwd,
    env: { ...process.env, ...Object.fromEntries(env.map(({ name, value }) => [name, value])) },
    stdin: "pipe",
    stdout: "pipe",
    stderr: "ignore",
    windowsHide: true,
  });
  const close = () => stopProcess(child);
  void lines(child.stdout, receive)
    .catch(() => {})
    .finally(() => {
      close();
      ended();
    });
  return {
    close,
    async send(message) {
      child.stdin.write(JSON.stringify(message) + "\n");
      await child.stdin.flush();
    },
  };
}

function http(
  { url, headers }: Extract<ReadyServer["transport"], { type: "http" }>,
  receive: (text: string) => void,
): Channel {
  const sent = new Headers(headers.map(({ name, value }): [string, string] => [name, value]));
  sent.set("Content-Type", "application/json");
  sent.set("Accept", "application/json, text/event-stream");
  return {
    started: (version) => sent.set("MCP-Protocol-Version", version),
    async send(message, signal) {
      const response = await fetch(url, {
        method: "POST",
        headers: sent,
        body: JSON.stringify(message),
        signal,
      });
      const session = response.headers.get("mcp-session-id");
      if (session) sent.set("Mcp-Session-Id", session);
      if (!response.ok) throw Error(`The server answered with ${response.status}.`);
      if (!response.body || response.status === 202) return;
      if (response.headers.get("content-type")?.includes("text/event-stream")) {
        let data = "";
        return lines(response.body, (line) => {
          const text = line.trimEnd();
          if (text.startsWith("data:")) data += text.slice(5);
          else if (!text && data) {
            receive(data);
            data = "";
          }
        });
      }
      let text = "";
      await lines(response.body, (line) => (text += line));
      receive(text);
    },
    close() {
      if (sent.has("Mcp-Session-Id"))
        void fetch(url, { method: "DELETE", headers: sent, signal: AbortSignal.timeout(2000) }).catch(
          () => {},
        );
    },
  };
}

/** A connection of the host's own to a server, as the CLIs share neither theirs nor an app's page. */
export async function connectServer(
  { transport }: ReadyServer,
  cwd: string,
  signal: AbortSignal,
  /** Told what the server says without being asked. */
  notified?: (message: object) => void,
) {
  const pending = new Map<number, PromiseWithResolvers<Record<string, unknown>>>();
  let count = 0;
  let open = true;
  function ended() {
    open = false;
    for (const { reject } of pending.values()) reject(Error("The server stopped."));
  }
  function receive(text: string) {
    let message: Message;
    try {
      message = JSON.parse(text);
    } catch {
      return;
    }
    const { id, method, result, error } = message ?? {};
    if (id === undefined) return void (method && notified?.(message));
    if (method) {
      const answer =
        method === "ping" ? { result: {} } : { error: { code: -32601, message: "Not supported" } };
      return void channel.send({ jsonrpc: "2.0", id, ...answer }).catch(() => {});
    }
    const asked = pending.get(Number(id));
    if (error) asked?.reject(Error(error.message || "The server refused."));
    else asked?.resolve(result ?? {});
  }
  const channel: Channel =
    transport.type === "stdio" ? stdio(transport, cwd, receive, ended) : http(transport, receive);

  async function request(method: string, params: object, signal: AbortSignal) {
    signal.throwIfAborted();
    if (!open) throw Error("The server stopped.");
    const id = ++count;
    const asked = Promise.withResolvers<Record<string, unknown>>();
    const stop = () => {
      asked.reject(signal.reason);
      const params = { requestId: id };
      channel.send({ jsonrpc: "2.0", method: "notifications/cancelled", params }).catch(() => {});
    };
    signal.addEventListener("abort", stop, { once: true });
    pending.set(id, asked);
    channel.send({ jsonrpc: "2.0", id, method, params }, signal).then(
      // Over HTTP the answer is part of the response. A process answers later.
      () => transport.type === "http" && asked.reject(Error("The server did not answer.")),
      asked.reject,
    );
    try {
      return await asked.promise;
    } finally {
      pending.delete(id);
      signal.removeEventListener("abort", stop);
    }
  }
  function close() {
    ended();
    channel.close();
  }
  let hello: Record<string, unknown>;
  try {
    hello = await request(
      "initialize",
      {
        protocolVersion: "2025-06-18",
        capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [appMime] } } },
        clientInfo: { name: "w-code-bun", version: "1.0.0" },
      },
      signal,
    );
    channel.started?.(String(hello.protocolVersion));
    await channel.send({ jsonrpc: "2.0", method: "notifications/initialized" }, signal);
  } catch (error) {
    close();
    throw error;
  }
  return {
    /** What the server said about itself. */
    hello,
    request,
    close,
    isOpen: () => open,
  };
}
export type Connection = Awaited<ReturnType<typeof connectServer>>;
