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
  const forget = (keys: string[]) => Promise.allSettled(keys.map((key) => secrets(key).delete()));

  // Saving waits for the credential store. One change at a time keeps rows and secrets in step.
  let queue: Promise<unknown> = Promise.resolve();
  function change(work: () => Promise<unknown>) {
    const done = queue.then(work).then(entries);
    queue = done.catch(() => {});
    return done;
  }
  function put(server: McpServer) {
    write.run(server.id, JSON.stringify(server));
    statuses.delete(server.id);
  }
  function existing(id: unknown) {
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
    change(async () => {
      const now = list().find(({ id }) => id === server.id);
      if (!now || party(now) !== party(server)) return;
      if (renews && now.grant?.join() !== server.grant?.join()) return;
      const { grant: before = [], ...rest } = now;
      const keys: string[] = [];
      try {
        if (grant) await grants.write(grant, keys);
        write.run(now.id, JSON.stringify(grant ? { ...rest, grant: keys } : rest));
      } catch (error) {
        await forget(keys);
        throw error;
      }
      await forget(before);
    });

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
      );
      signIns.get(server.id)?.flow.cancel();
      const done = flow.done.then(async (grant) => {
        await replaceGrant(server, grant);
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
      for (const { flow } of signIns.values()) flow.cancel();
    },
    save: (input: unknown) =>
      change(async () => {
        if (!isServerInput(input)) throw Error("Invalid MCP server");
        const before = input.id === undefined ? undefined : existing(input.id);
        const others = list().filter((server) => server.id !== input.id);
        const problem = serverProblem(
          input,
          others.map((server) => server.name),
        );
        if (problem) throw Error(problem.message);
        const { project } = input;
        if (project !== undefined && project !== before?.project && !isProject(project))
          throw Error("Unknown project");
        const saved = new Set(secretsOf(before));
        const added: string[] = [];
        async function keep(value: McpInputValue): Promise<McpValue> {
          const { name } = value;
          if ("value" in value) return { name, value: value.value };
          if ("secret" in value) {
            if (!saved.has(value.secret)) throw Error("Invalid MCP server");
            return { name, secret: value.secret };
          }
          const key = crypto.randomUUID();
          added.push(key);
          await secrets(key)
            .set(value.set)
            .catch(() => {
              throw Error(`The credential store of this computer did not take ${name}.`);
            });
          return { name, secret: key };
        }
        try {
          const values: McpValue[] = [];
          for (const value of valuesOf(input.transport)) values.push(await keep(value));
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
                    ...(client.secret ? { secret: await keep(client.secret) } : {}),
                  },
                }
              : {}),
          };
          if (before?.grant && canSignIn(server) && party(server) === party(before))
            server.grant = before.grant;
          put(server);
          // A value changed in 1Password is read anew once its server is saved again.
          vault.forget();
          const kept = keysOf(server);
          await forget(keysOf(before).filter((key) => !kept.includes(key)));
        } catch (error) {
          await forget(added);
          throw error;
        }
      }),
    enable: (id: unknown, enabled: unknown) =>
      change(async () => {
        if (typeof enabled !== "boolean") throw Error("Invalid MCP server");
        put({ ...existing(id), enabled });
      }),
    remove: (id: unknown) =>
      change(async () => {
        const server = existing(id);
        drop.run(server.id);
        statuses.delete(server.id);
        signIns.get(server.id)?.flow.cancel();
        await forget(keysOf(server));
      }),
    /** The servers a turn in this project gets, or undefined when there are none. */
    async forTurn(
      project: string | undefined,
      provider: Provider,
      env = process.env,
    ): Promise<ServersForTurn | undefined> {
      const applying = list().filter((server) => appliesTo(server, project));
      const report: ServersForTurn["report"] = (reports) => {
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
      const servers: ReadyServer[] = [];
      for (const { id, name, transport } of applying) {
        try {
          const values = [];
          for (const value of valuesOf<McpValue>(transport)) {
            const text =
              "secret" in value
                ? await secrets(value.secret)
                    .get()
                    .catch(() => null)
                : value.value;
            if (text === null)
              throw Error(
                `The saved value of ${value.name} is gone. Edit the server and enter it again.`,
              );
            const filled = expandValue(text, env);
            if ("missing" in filled)
              throw Error(`${value.name} needs ${filled.missing}, which is not set in the environment.`);
            values.push({
              name: value.name,
              value: await vault.reveal(filled.value),
              sensitive: "secret" in value || filled.expanded || vault.isReference(filled.value),
            });
          }
          // Read again, as another turn may have renewed it while this one was preparing.
          const signedIn = list().find((server) => server.id === id && server.grant);
          if (signedIn) {
            const token = await grants.token(signedIn, (grant) => replaceGrant(signedIn, grant, true));
            values.push({ name: "Authorization", value: "Bearer " + token, sensitive: true });
          }
          servers.push({ name, transport: withValues(transport, values) });
        } catch (error) {
          report([{ name, state: "failed", error: error instanceof Error ? error.message : "Failed" }]);
        }
      }
      return servers.length ? { servers, report } : undefined;
    },
  };
}
