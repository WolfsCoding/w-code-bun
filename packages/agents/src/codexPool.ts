import { Effect, Exit, Scope } from "effect";
import { connect, type Json } from "./appServer";
import { startCli, type Env } from "./process";

type Handlers = Parameters<typeof connect>[1] & { failed: (error: Error) => void };
type Launch = {
  command: string[];
  env: Env;
  cwd: string;
  account: string;
  access: string;
  skills?: string;
  session?: string;
};
export type CodexPool = ReturnType<typeof createCodexPool>;
export type CodexLease = ReturnType<CodexPool["join"]>;

/** One stdio connection and initialize handshake per compatible set of concurrent turns. */
function open({ command, cwd, env }: Launch, retire: () => void) {
  const cli = startCli(command, { cwd, env, signal: new AbortController().signal, discardStderr: true });
  const members = new Set<Handlers>();
  // Keep the ID reserved while Codex unloads it. Resuming too early would reuse
  // the previous thread's MCP credentials, even when the account hasn't changed.
  const routes = new Map<string, Handlers | null>();
  const owner = (id: unknown) => (typeof id === "string" ? routes.get(id) : undefined);
  const rpc = connect(cli, {
    notify(method, params) {
      const thread = params.thread as { id?: string; parentThreadId?: string } | undefined;
      const id = params.threadId ?? thread?.id;
      if (method === "thread/closed" && typeof id === "string" && routes.get(id) === null)
        return void routes.delete(id);
      if (method === "thread/started" && thread?.id && !routes.has(thread.id)) {
        const parent = owner(thread.parentThreadId);
        if (parent) routes.set(thread.id, parent);
      }
      const target = owner(id);
      if (!target) return;
      const item = params.item as { tool?: string; receiverThreadIds?: string[] } | undefined;
      if (item?.tool === "spawnAgent")
        for (const child of item.receiverThreadIds ?? [])
          if (!routes.has(child)) routes.set(child, target);
      target.notify(method, params);
    },
    async request(method, params) {
      // Never guess whose permission card to open, even with just one subscriber.
      return owner(params.threadId)?.request(method, params);
    },
  });
  const ready = Effect.runPromise(rpc.initialize.pipe(Effect.timeout("15 seconds")));
  const unsubscribe = (threadId: string) =>
    rpc.request("thread/unsubscribe", { threadId }).pipe(Effect.timeoutOption(1000), Effect.ignore);
  let closing: Promise<void> | undefined;
  function close() {
    retire();
    return (closing ??= (async () => {
      try {
        void cli.end();
        await Effect.runPromise(
          Effect.timeoutOption(
            Effect.promise(() => cli.child.exited),
            1500,
          ),
        );
      } finally {
        await cli.close();
      }
    })());
  }
  const fail = () => {
    if (closing) return;
    // Process stderr can contain diagnostics belonging to another thread.
    for (const member of members) member.failed(Error("The shared Codex app-server disconnected."));
    void close();
  };
  void rpc.closed.then(fail, fail);
  void ready.catch(fail);

  return {
    close() {
      fail();
      return close();
    },
    has: (session: string) => routes.has(session),
    join(handlers: Handlers, session?: string) {
      const scope = Scope.makeUnsafe();
      members.add(handlers);
      const bind = (id: string) => {
        if (!id || !members.has(handlers) || (routes.has(id) && owner(id) !== handlers))
          throw Error("Codex returned an unavailable thread.");
        routes.set(id, handlers);
      };
      if (session) bind(session);
      // Stopping while thread/start is in flight must still unload its eventual
      // reply. The shared process may live for hours after this member leaves.
      const request = (method: string, params: Json) => {
        const call = rpc.request(method, params);
        if (method !== "thread/start" && method !== "thread/fork" && method !== "thread/resume")
          return call;
        return Effect.tryPromise({
          try: async () => {
            const result = await Effect.runPromise(call.pipe(Effect.timeout("60 seconds")));
            const id = (result.thread as { id: string }).id;
            if (members.has(handlers)) bind(id);
            else if (!closing && !owner(id)) {
              routes.set(id, null);
              await Effect.runPromise(unsubscribe(id));
            }
            return result;
          },
          catch: (cause) => (cause instanceof Error ? cause : Error(String(cause))),
        });
      };
      return {
        scope,
        initialize: Effect.tryPromise({
          try: () => ready,
          catch: () => Error("Codex did not initialize."),
        }),
        request,
        async release() {
          if (!members.delete(handlers)) return;
          const ids: string[] = [];
          for (const [id, member] of routes) {
            if (member !== handlers) continue;
            routes.set(id, null);
            ids.push(id);
          }
          const shutdown = !members.size ? close() : closing;
          await Effect.runPromise(Scope.close(scope, Exit.void));
          if (shutdown) return shutdown;
          await Effect.runPromise(
            Effect.forEach(ids, unsubscribe, { concurrency: "unbounded", discard: true }),
          );
        },
      };
    },
  };
}

export function createCodexPool() {
  const servers = new Map<ReturnType<typeof open>, string>();
  let closed = false;
  return {
    join(launch: Launch, handlers: Handlers) {
      if (closed) throw Error("Codex pool closed.");
      const { session, env, ...settings } = launch;
      // Never log this key. It includes the environment overrides for external servers.
      const key = JSON.stringify([settings, Object.entries(env).sort(([a], [b]) => a.localeCompare(b))]);
      for (const [server, existing] of servers)
        if (key === existing && (!session || !server.has(session)))
          return server.join(handlers, session);
      const server = open(launch, () => servers.delete(server));
      servers.set(server, key);
      return server.join(handlers, session);
    },
    async close() {
      closed = true;
      await Promise.all([...servers.keys()].map((server) => server.close()));
    },
  };
}
