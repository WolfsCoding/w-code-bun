import { Context, Data, Deferred, Effect, Exit, Layer, Scope, Stream } from "effect";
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
  close: () => void | Promise<void>;
  listen?: Effect.Effect<void, McpError>;
  started?: (version: string) => void;
};
const maxMessage = 16 * 1024 * 1024;

/** Reads complete lines. A server that never ends one cannot fill the memory. */
function lines(body: ReadableStream<Uint8Array>, line: (text: string) => void) {
  return Effect.suspend(() => {
    let buffer = "";
    return Stream.fromReadableStream({ evaluate: () => body, onError: failed }).pipe(
      Stream.decodeText(),
      Stream.runForEach((chunk) =>
        Effect.try({
          try() {
            buffer += chunk;
            const parts = buffer.split("\n");
            buffer = parts.pop()!;
            parts.forEach(line);
            if (buffer.length > maxMessage) throw Error("The server sent too much.");
          },
          catch: failed,
        }),
      ),
      Effect.andThen(Effect.try({ try: () => line(buffer), catch: failed })),
    );
  });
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
  let stopping: Promise<void> | undefined;
  const close = () => (stopping ??= stopProcess(child));
  return {
    listen: lines(child.stdout, receive).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          ended();
          void close();
        }),
      ),
    ),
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
        return Effect.runPromise(
          lines(response.body, (line) => {
            const text = line.trimEnd();
            if (text.startsWith("data:")) data += text.slice(5);
            else if (!text && data) {
              receive(data);
              data = "";
            }
          }),
          { signal },
        );
      }
      let text = "";
      await Effect.runPromise(
        lines(response.body, (line) => (text += line)),
        { signal },
      );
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

export class McpError extends Data.TaggedError("McpError")<{ message: string }> {}
const failed = (cause: unknown) =>
  new McpError({ message: cause instanceof Error ? cause.message : String(cause) });
type Answer = Record<string, unknown>;

/** A single connection owns its listener and all outstanding RPCs, across multiple callers. */
const connect = Effect.fn("McpClient.connect")(function* (
  { transport }: ReadyServer,
  cwd: string,
  notified?: (message: object) => void,
) {
  const pending = new Map<number, Deferred.Deferred<Answer, McpError>>();
  let count = 0;
  let open = true;
  function ended() {
    open = false;
    for (const reply of pending.values())
      Deferred.doneUnsafe(reply, Exit.fail(failed("The server stopped.")));
    pending.clear();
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
    const reply = pending.get(Number(id));
    if (reply)
      Deferred.doneUnsafe(
        reply,
        error ? Exit.fail(failed(error.message || "The server refused.")) : Exit.succeed(result ?? {}),
      );
  }
  const channel: Channel = yield* Effect.acquireRelease(
    Effect.try({
      try: () =>
        transport.type === "stdio" ? stdio(transport, cwd, receive, ended) : http(transport, receive),
      catch: failed,
    }),
    (channel) =>
      Effect.promise(async () => {
        ended();
        await channel.close();
      }),
  );
  if (channel.listen) {
    yield* Effect.forkScoped(channel.listen, { startImmediately: true });
    // Stop before interrupting the reader. On Windows the pipe can stay held until process exit.
    yield* Effect.addFinalizer(() =>
      Effect.sync(() => {
        ended();
        void channel.close();
      }),
    );
  }
  const send = (frame: object) =>
    Effect.tryPromise({
      try: (signal) => channel.send({ jsonrpc: "2.0", ...frame }, signal),
      catch: failed,
    });
  const request = Effect.fn("McpClient.request")(function* (method: string, params: object) {
    if (!open) return yield* Effect.fail(failed("The server stopped."));
    const id = ++count;
    const asked = yield* Deferred.make<Answer, McpError>();
    pending.set(id, asked);
    return yield* Effect.gen(function* () {
      // The response may arrive before the send completes, especially over SSE.
      yield* send({ id, method, params }).pipe(
        Effect.matchEffect({
          onFailure: (error) => Deferred.fail(asked, error),
          onSuccess: () =>
            transport.type === "http"
              ? Deferred.fail(asked, failed("The server did not answer."))
              : Effect.void,
        }),
        Effect.forkScoped({ startImmediately: true }),
      );
      return yield* Deferred.await(asked).pipe(
        Effect.onInterrupt(() =>
          Effect.sync(() => {
            if (open)
              void channel
                .send(
                  {
                    jsonrpc: "2.0",
                    method: "notifications/cancelled",
                    params: { requestId: id },
                  },
                  AbortSignal.timeout(2000),
                )
                .catch(() => {});
          }),
        ),
      );
    }).pipe(Effect.scoped, Effect.ensuring(Effect.sync(() => pending.delete(id))));
  });
  const hello = yield* request("initialize", {
    protocolVersion: "2025-06-18",
    capabilities: { extensions: { "io.modelcontextprotocol/ui": { mimeTypes: [appMime] } } },
    clientInfo: { name: "w-code-bun", version: "1.0.0" },
  });
  channel.started?.(String(hello.protocolVersion));
  yield* send({ method: "notifications/initialized" });
  return { hello, request, isOpen: () => open };
});

export type McpSession = Effect.Success<ReturnType<typeof connect>>;
export class McpClient extends Context.Service<McpClient, { connect: typeof connect }>()(
  "w-code/McpClient",
) {}
export const mcpClientLayer = Layer.succeed(McpClient, { connect });

async function run<A>(effect: Effect.Effect<A, McpError>, signal: AbortSignal) {
  signal.throwIfAborted();
  try {
    return await Effect.runPromise(effect, { signal });
  } catch (error) {
    signal.throwIfAborted();
    throw error instanceof McpError ? Error(error.message) : error;
  }
}

/** The handshake signal expires independently of the connection and later requests. */
export async function connectServer(
  server: ReadyServer,
  cwd: string,
  signal: AbortSignal,
  notified?: (message: object) => void,
) {
  const scope = Scope.makeUnsafe();
  const close = () => Effect.runPromise(Scope.close(scope, Exit.void));
  try {
    const client = await run(
      Effect.flatMap(McpClient, (service) =>
        Scope.provide(service.connect(server, cwd, notified), scope),
      ).pipe(Effect.provide(mcpClientLayer)),
      signal,
    );
    return {
      ...client,
      request: (method: string, params: object, signal: AbortSignal) =>
        run(client.request(method, params), signal),
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}
export type Connection = Awaited<ReturnType<typeof connectServer>>;
