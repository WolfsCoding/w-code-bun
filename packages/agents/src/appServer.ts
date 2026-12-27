import { Deferred, Effect, Exit, Stream } from "effect";
import type { startCli } from "./process";

export type Json = Record<string, unknown>;
type Frame = {
  jsonrpc?: "2.0";
  id?: number | string;
  method?: string;
  params?: Json;
  result?: Json;
  error?: Json;
};

/** Speaks JSON-RPC with an agent over an open process: `codex app-server`, or one that knows ACP. */
export function connect(
  cli: ReturnType<typeof startCli>,
  handlers: {
    notify: (method: string, params: Json) => void;
    /** The answer to a request of the agent. Undefined refuses it as unknown. */
    request: (method: string, params: Json) => Promise<Json | undefined>;
  },
  /** Codex leaves the version out of its frames. */
  { name, version }: { name: string; version?: "2.0" } = { name: "Codex" },
) {
  const waiting = new Map<number | string, Deferred.Deferred<Json, Error>>();
  let last = 0;
  let open = true;
  const disconnected = () => Error(`${name} closed the connection.`);
  const send = (frame: Frame) =>
    cli.send(JSON.stringify(version ? { jsonrpc: version, ...frame } : frame) + "\n");
  const receive = (raw: object) =>
    Effect.gen(function* () {
      const { id, method, params = {}, result, error } = raw as Frame;
      if (method === undefined) {
        const call = id === undefined ? undefined : waiting.get(id);
        if (call)
          yield* Deferred.done(
            call,
            error
              ? Exit.fail(Error(String(error.message ?? `${name} refused a request.`), { cause: error }))
              : Exit.succeed(result ?? {}),
          );
      } else if (id === undefined) handlers.notify(method, params);
      else {
        // Permission cards may stay open while unrelated frames arrive.
        yield* Effect.tryPromise(() => handlers.request(method, params)).pipe(
          Effect.match({
            onSuccess: (answer): Frame =>
              answer
                ? { id, result: answer }
                : { id, error: { code: -32601, message: "Not supported by W Code Bun" } },
            onFailure: ({ cause }) => ({ id, error: { code: -32603, message: String(cause) } }),
          }),
          Effect.flatMap(send),
          Effect.forkIn(cli.scope, { startImmediately: true }),
        );
      }
    });
  const closed = Effect.runPromise(
    Stream.runForEach(cli.frames, receive).pipe(
      Effect.ensuring(
        Effect.sync(() => {
          open = false;
        }),
      ),
    ),
  );
  // Give process watchers a chance to report the exit code before failing pending calls.
  Effect.runFork(
    Effect.gen(function* () {
      yield* Effect.all(
        [closed, cli.child.exited, cli.stderr].map((p) =>
          Effect.ignore(Effect.tryPromise((): Promise<unknown> => p)),
        ),
        { concurrency: "unbounded" },
      );
      yield* Effect.sleep(0);
      for (const call of waiting.values()) yield* Deferred.fail(call, disconnected());
    }),
  );
  const request = Effect.fn("AgentRpc.request")(function* (method: string, params: Json) {
    if (!open) return yield* Effect.fail(disconnected());
    const id = ++last;
    const reply = yield* Deferred.make<Json, Error>();
    waiting.set(id, reply);
    return yield* send({ id, method, params }).pipe(
      Effect.andThen(Deferred.await(reply)),
      Effect.ensuring(Effect.sync(() => waiting.delete(id))),
    );
  });
  const initialize = request("initialize", {
    clientInfo: { name: "w-code-bun", title: "W Code Bun", version: "0" },
    capabilities: { experimentalApi: true, requestAttestation: false },
  }).pipe(Effect.tap(send({ method: "initialized" })));
  return {
    closed,
    request,
    initialize,
    notify: (method: string, params?: Json) => void Effect.runFork(send({ method, params })),
    call: (method: string, params: Json) => Effect.runPromise(request(method, params)),
    open: () => Effect.runPromise(Effect.asVoid(initialize)),
  };
}
