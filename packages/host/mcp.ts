import type { Database } from "bun:sqlite";
import type { Provider } from "../agents";
import type { ServersForTurn } from "../agents/mcp";
import type { SecretStore } from "../connect/secrets";
import {
  appliesTo,
  expandValue,
  isServerInput,
  serverProblem,
  valuesOf,
  withValues,
  type McpServer,
  type McpServerEntry,
  type McpStatus,
  type McpValue,
  type ReadyServer,
} from "../mcp";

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
export function mcpStore(db: Database, secrets: McpSecrets, isProject: (id: string) => boolean) {
  db.run("CREATE TABLE IF NOT EXISTS mcpServers(id TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const rows = db.query<{ data: string }, []>("SELECT data FROM mcpServers ORDER BY rowid");
  const write = db.query(
    "INSERT INTO mcpServers VALUES (?,?) ON CONFLICT(id) DO UPDATE SET data=excluded.data",
  );
  const drop = db.query("DELETE FROM mcpServers WHERE id=?");
  const list = () => rows.all().map((row): McpServer => JSON.parse(row.data));
  const statuses = new Map<string, Map<Provider, McpStatus>>();
  const entries = (): McpServerEntry[] =>
    list().map((server) => ({ ...server, statuses: [...(statuses.get(server.id)?.values() ?? [])] }));
  const keysOf = (server?: McpServer) =>
    server
      ? valuesOf<McpValue>(server.transport).flatMap((value) =>
          "secret" in value ? [value.secret] : [],
        )
      : [];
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

  return {
    entries,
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
        const saved = new Set(keysOf(before));
        const added: string[] = [];
        try {
          const values: McpValue[] = [];
          for (const value of valuesOf(input.transport)) {
            if ("set" in value) {
              const key = crypto.randomUUID();
              added.push(key);
              await secrets(key)
                .set(value.set)
                .catch(() => {
                  throw Error(`The credential store of this computer did not take ${value.name}.`);
                });
              values.push({ name: value.name, secret: key });
            } else if ("secret" in value) {
              if (!saved.has(value.secret)) throw Error("Invalid MCP server");
              values.push({ name: value.name, secret: value.secret });
            } else values.push({ name: value.name, value: value.value });
          }
          const server: McpServer = {
            id: before?.id ?? crypto.randomUUID(),
            name: input.name,
            enabled: before?.enabled ?? true,
            ...(project === undefined ? {} : { project }),
            transport: withValues(input.transport, values),
          };
          put(server);
          const kept = keysOf(server);
          await forget([...saved].filter((key) => !kept.includes(key)));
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
        const now = new Map(list().map((server) => [server.id, JSON.stringify(server)]));
        for (const { name, ...state } of reports) {
          const server = applying.find((item) => item.name === name);
          // A server edited while the turn ran has nothing to do with this result.
          if (!server || now.get(server.id) !== JSON.stringify(server)) continue;
          const known = statuses.get(server.id) ?? new Map<Provider, McpStatus>();
          statuses.set(server.id, known.set(provider, { ...state, provider, time: Date.now() }));
        }
      };
      const servers: ReadyServer[] = [];
      for (const { name, transport } of applying) {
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
              value: filled.value,
              sensitive: "secret" in value || filled.expanded,
            });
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
