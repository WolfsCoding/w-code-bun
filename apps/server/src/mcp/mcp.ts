import { Effect, Exit, FiberSet, Scope, Semaphore } from "effect";
import type { Database } from "bun:sqlite";
import type { Provider } from "@w-code/agents";
import type { ServersForTurn } from "@w-code/agents/mcp";
import type { SecretStore } from "@w-code/connect/secrets";
import { startSignIn, type Grant, type SignIn } from "@w-code/mcp/oauth";
import { grantStore } from "./mcpGrant";
import { onePassword } from "../system/onePassword";
import {
  appliesTo,
  canSignIn,
  expandValue,
  isServerInput,
  serverProblem,
  valuesOf,
  withValues,
  type McpInputValue,
  type McpServer,
  type McpServerEntry,
  type McpStatus,
  type McpValue,
  type ReadyServer,
} from "@w-code/mcp";

/** One entry of the credential store. The key is a random name kept beside the server. */
export type McpSecrets = (key: string) => SecretStore;
/** For a host that was given no store. A secret is refused, never kept somewhere else. */
export const noSecrets: McpSecrets = () => ({
  get: async () => null,
  set: () => Promise.reject(Error("No credential store")),
  delete: async () => {},
});

/**
 * The MCP servers the user typed into Settings. A row holds names, addresses and the keys of its
 * secrets. The secrets themselves are in the credential store only.
 */
export function mcpStore(
  db: Database,
  secrets: McpSecrets,
  isProject: (id: string) => boolean,
  vault = onePassword(() => ""),
) {
  db.run("CREATE TABLE IF NOT EXISTS mcpServers(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM mcpServers ORDER BY rowid");
  const write = db.query(
    "INSERT INTO mcpServers VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  );
  const drop = db.query("DELETE FROM mcpServers WHERE id=?");
  const list = () => rows.all().map((row): McpServer => JSON.parse(row.data));
  const statuses = new Map<string, Map<Provider, McpStatus>>();
  const entries = (): McpServerEntry[] =>
    list().map(({ grant, ...server }) => ({
      ...server,
      signedIn: !!grant,
      statuses: [...(statuses.get(server.id)?.values() ?? [])],
    }));
  const secretsOf = (server?: McpServer) =>
    server
      ? [
          ...valuesOf(server.transport),
          ...(server.client?.secret ? [server.client.secret] : []),
        ].flatMap((value) => ("secret" in value ? [value.secret] : []))
      : [];
  const keysOf = (server?: McpServer) => [...secretsOf(server), ...(server?.grant ?? [])];
  /** What a sign-in belongs to. It is no use to a server with another address or client. */
  const party = ({ transport, client }: McpServer) =>
    JSON.stringify([transport.type === "http" && transport.url, client]);
  // A leftover entry is unreachable without its key, so a failed delete does not undo the change.
  const asError = (cause: unknown) => (cause instanceof Error ? cause : Error(String(cause)));
  const attempt = <A>(work: () => Promise<A>) => Effect.tryPromise({ try: work, catch: asError });
  const erase = (key: string) => Promise.try(() => secrets(key).delete()).catch(() => {});
  const forget = (keys: string[]) =>
    Effect.suspend(() => {
      // Start every rollback even in a failure finalizer. A stuck OS delete must
      // not prevent closing the profile, and never needs to touch SQLite again.
      const erased = Promise.all(keys.map(erase));
      return Effect.promise(() => erased).pipe(Effect.interruptible, Effect.asVoid);
    });
  const shutdown = new AbortController();
  const scope = Scope.makeUnsafe();
  const mutate = Effect.runSync(Scope.provide(FiberSet.makeRuntimePromise(), scope));
  let closing: Promise<void> | undefined;
  // One writer holds the permit through the credential writes, row replacement and cleanup.
  const updates = Semaphore.makeUnsafe(1);
  function change(work: Effect.Effect<unknown, Error>) {
    if (shutdown.signal.aborted) return Promise.reject<McpServerEntry[]>(shutdown.signal.reason);
    return mutate(work.pipe(Effect.map(entries), updates.withPermit)).catch((error) => {
      shutdown.signal.throwIfAborted();
      throw error;
    });
  }
  // An OS credential write cannot be interrupted. Until it settles the OS call owns those
  // keys. On cancellation it deletes them itself, without resuming the SQLite transaction.
  const stage = (added: string[], write: (keys: string[], signal: AbortSignal) => Promise<void>) =>
    Effect.tryPromise({
      try: async (signal) => {
        const keys: string[] = [];
        try {
          await write(keys, signal);
        } finally {
          if (signal.aborted || shutdown.signal.aborted) await Promise.all(keys.map(erase));
          else added.push(...keys);
        }
      },
      catch: asError,
    });
  function put(server: McpServer) {
    write.run(server.id, JSON.stringify(server));
    statuses.delete(server.id);
  }
  function existing(id: unknown) {
    shutdown.signal.throwIfAborted();
    const server = list().find((item) => item.id === id);
    if (!server) throw Error("This MCP server no longer exists.");
    return server;
  }

  const grants = grantStore(secrets, vault);
  const signIns = new Map<string, { flow: SignIn; done: Promise<McpServerEntry[]> }>();
  /**
   * Replaces the sign-in of `server`, unless the server changed since. A turn that `renews` it does
   * so only while the user has not signed in or out meanwhile.
   */
  const replaceGrant = (server: McpServer, grant?: Grant, renews = false) =>
    change(
      Effect.gen(function* () {
        const now = list().find(({ id }) => id === server.id);
        if (!now || party(now) !== party(server)) return;
        if (renews && now.grant?.join() !== server.grant?.join()) return;
        const { grant: before = [], ...rest } = now;
        const keys: string[] = [];
        yield* Effect.gen(function* () {
          if (grant) yield* stage(keys, (pending, signal) => grants.write(grant, pending, signal));
          yield* Effect.try({
            try: () => write.run(now.id, JSON.stringify(grant ? { ...rest, grant: keys } : rest)),
            catch: asError,
          });
        }).pipe(Effect.onError(() => forget(keys)));
        yield* forget(before);
      }),
    );

  return {
    entries,
    /** Resolves to the page the user approves the sign-in on. The host waits for the answer. */
    async signIn(id: unknown) {
      const server = existing(id);
      const { transport, client } = server;
      if (transport.type !== "http" || !canSignIn(server))
        throw Error("Only a URL server without an Authorization header can be signed in to.");
      const secret =
        client?.secret && "secret" in client.secret
          ? await secrets(client.secret.secret).get()
          : undefined;
      if (secret === null)
        throw Error("The saved client secret is gone. Edit the server and enter it again.");
      const flow = await startSignIn(
        transport.url,
        client && {
          id: client.id,
          issuer: client.issuer,
          secret: secret && (await vault.reveal(secret, true)),
        },
        undefined,
        shutdown.signal,
      );
      signIns.get(server.id)?.flow.cancel();
      const done = flow.done.then(async (grant) => {
        await replaceGrant(server, grant);
        shutdown.signal.throwIfAborted();
        // What the agents said before no longer holds.
        statuses.delete(server.id);
        return entries();
      });
      const waiting = { flow, done };
      signIns.set(server.id, waiting);
      void done
        .catch(() => {})
        .finally(() => signIns.get(server.id) === waiting && signIns.delete(server.id));
      return flow.url;
    },
    /** Resolves once the sign-in that is waiting is over. */
    signedIn: (id: unknown) => signIns.get(existing(id).id)?.done ?? entries(),
    cancelSignIn(id: unknown) {
      signIns.get(existing(id).id)?.flow.cancel();
      return entries();
    },
    signOut: async (id: unknown) => {
      const server = existing(id);
      statuses.delete(server.id);
      return replaceGrant(server);
    },
    close() {
      if (closing) return closing;
      for (const { flow } of signIns.values()) flow.cancel();
      shutdown.abort(Error("The MCP store was closed."));
      return (closing = Effect.runPromise(Scope.close(scope, Exit.void)));
    },
    save: (input: unknown) =>
      change(
        Effect.gen(function* () {
          if (!isServerInput(input)) return yield* Effect.fail(Error("Invalid MCP server"));
          const before = input.id === undefined ? undefined : existing(input.id);
          const others = list().filter((server) => server.id !== input.id);
          const problem = serverProblem(
            input,
            others.map((server) => server.name),
          );
          if (problem) return yield* Effect.fail(Error(problem.message));
          const { project } = input;
          if (project !== undefined && project !== before?.project && !isProject(project))
            return yield* Effect.fail(Error("Unknown project"));
          const saved = new Set(secretsOf(before));
          const added: string[] = [];
          const keep = (value: McpInputValue): Effect.Effect<McpValue, Error> => {
            const { name } = value;
            if ("value" in value) return Effect.succeed({ name, value: value.value });
            if ("secret" in value)
              return saved.has(value.secret)
                ? Effect.succeed({ name, secret: value.secret })
                : Effect.fail(Error("Invalid MCP server"));
            const key = crypto.randomUUID();
            return stage(added, (pending) => {
              pending.push(key);
              return secrets(key).set(value.set);
            }).pipe(
              Effect.mapError(() =>
                Error(`The credential store of this computer did not take ${name}.`),
              ),
              Effect.as({ name, secret: key }),
            );
          };
          const server = yield* Effect.gen(function* () {
            const values = yield* Effect.forEach(valuesOf(input.transport), keep);
            const { client } = input;
            const server: McpServer = {
              id: before?.id ?? crypto.randomUUID(),
              name: input.name,
              enabled: before?.enabled ?? true,
              ...(project === undefined ? {} : { project }),
              transport: withValues(input.transport, values),
              ...(client && input.transport.type === "http"
                ? {
                    client: {
                      id: client.id,
                      ...(client.issuer === undefined ? {} : { issuer: client.issuer }),
                      ...(client.secret ? { secret: yield* keep(client.secret) } : {}),
                    },
                  }
                : {}),
            };
            if (before?.grant && canSignIn(server) && party(server) === party(before))
              server.grant = before.grant;
            yield* Effect.try({ try: () => put(server), catch: asError });
            return server;
          }).pipe(Effect.onError(() => forget(added)));
          vault.forget();
          const kept = keysOf(server);
          yield* forget(keysOf(before).filter((key) => !kept.includes(key)));
        }),
      ),
    enable: (id: unknown, enabled: unknown) =>
      change(
        Effect.try({
          try: () => {
            if (typeof enabled !== "boolean") throw Error("Invalid MCP server");
            put({ ...existing(id), enabled });
          },
          catch: asError,
        }),
      ),
    remove: (id: unknown) =>
      change(
        Effect.gen(function* () {
          const server = existing(id);
          drop.run(server.id);
          statuses.delete(server.id);
          signIns.get(server.id)?.flow.cancel();
          yield* forget(keysOf(server));
        }),
      ),
    /** The servers a turn in this project gets, or undefined when there are none. */
    async forTurn(
      project: string | undefined,
      provider: Provider,
      env = process.env,
    ): Promise<ServersForTurn | undefined> {
      shutdown.signal.throwIfAborted();
      const applying = list().filter((server) => appliesTo(server, project));
      const report: ServersForTurn["report"] = (reports) => {
        if (shutdown.signal.aborted) return;
        // The turn itself can renew or lose the sign-in.
        const settings = ({ grant: _, ...server }: McpServer) => JSON.stringify(server);
        const now = new Map(list().map((server) => [server.id, settings(server)]));
        for (const { name, ...state } of reports) {
          const server = applying.find((item) => item.name === name);
          // A server edited while the turn ran has nothing to do with this result.
          if (!server || now.get(server.id) !== settings(server)) continue;
          const known = statuses.get(server.id) ?? new Map<Provider, McpStatus>();
          statuses.set(server.id, known.set(provider, { ...state, provider, time: Date.now() }));
        }
      };
      const resolve = Effect.fn("McpStore.resolve")(function* ({ id, name, transport }: McpServer) {
        const values = yield* Effect.forEach(valuesOf<McpValue>(transport), (value) =>
          Effect.gen(function* () {
            const text =
              "secret" in value
                ? yield* attempt(() => secrets(value.secret).get()).pipe(
                    Effect.catch(() => Effect.succeed(null)),
                  )
                : value.value;
            if (text === null)
              return yield* Effect.fail(
                Error(`The saved value of ${value.name} is gone. Edit the server and enter it again.`),
              );
            const filled = expandValue(text, env);
            if ("missing" in filled)
              return yield* Effect.fail(
                Error(`${value.name} needs ${filled.missing}, which is not set in the environment.`),
              );
            return {
              name: value.name,
              value: yield* attempt(() => vault.reveal(filled.value)),
              sensitive: "secret" in value || filled.expanded || vault.isReference(filled.value),
            };
          }),
        );
        // A concurrent turn may have renewed the grant while secrets were resolving.
        const signedIn = list().find((server) => server.id === id && server.grant);
        if (signedIn) {
          const token = yield* attempt(() =>
            grants.token(signedIn, (grant) => replaceGrant(signedIn, grant, true)),
          );
          values.push({ name: "Authorization", value: "Bearer " + token, sensitive: true });
        }
        return { name, transport: withValues(transport, values) } satisfies ReadyServer;
      });
      const servers = await Effect.runPromise(
        Effect.forEach(applying, (server) =>
          resolve(server).pipe(
            Effect.catch((error) =>
              Effect.sync(() => {
                report([{ name: server.name, state: "failed", error: error.message }]);
                return undefined;
              }),
            ),
          ),
        ).pipe(Effect.map((ready) => ready.filter((item) => item !== undefined))),
        { signal: shutdown.signal },
      );
      return servers.length ? { servers, report } : undefined;
    },
  };
}
