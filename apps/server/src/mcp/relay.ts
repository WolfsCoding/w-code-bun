// Follows CommandRelay and StdioCatalog in T3 Code's apps/server/src/mcp.
import type { Provider } from "@w-code/agents";
import type { ServersForTurn } from "@w-code/agents/mcp";
import { valuesOf, type ReadyServer } from "@w-code/mcp";
import { connectServer, type Connection } from "@w-code/mcp/client";
import { streamAnswer } from "../agents/agentServer";

/** What a server told about itself and its tools. Without it, the agent starts the server. */
type Known = {
  time: number;
  told?: { hello: { capabilities: object }; lists: Map<string, object> };
};
type Route = {
  key: string;
  server: ReadyServer;
  root: string;
  told: NonNullable<Known["told"]>;
  connection?: Promise<Connection>;
  /** The calls that wait for an answer, which also take what the server says meanwhile. */
  notify: Set<(message: object) => void>;
};
type Message = { id?: string | number; method?: string; params?: object };

export const relayPath = "/mcp/relay";
const MAX_AGE = 4 * 60 * 60_000;
const lists = { tools: "tools/list", resources: "resources/list", prompts: "prompts/list" };

async function ask({ hello, request }: Connection): Promise<Known["told"]> {
  const { capabilities, ...about } = hello as { capabilities?: Record<string, object> };
  const offers = Object.entries(lists).filter(([name]) => capabilities?.[name]);
  if (!capabilities?.tools || capabilities.experimental) return;
  const answers = new Map<string, object>();
  for (const [, method] of offers) {
    const answer = await request(method, {}, AbortSignal.timeout(15_000));
    // The next page can depend on the process that gave the first one.
    if (answer.nextCursor || (method === lists.tools && !(answer.tools as unknown[])?.length)) return;
    answers.set(method, answer);
  }
  const kept = Object.fromEntries(offers.map(([name]) => [name, capabilities[name]]));
  return { hello: { ...about, capabilities: kept }, lists: answers };
}

/**
 * Starts the command servers of a run on their first call. Claude Code would start each of them
 * with every turn and wait for the slowest one before it asks the model.
 */
export function mcpRelay(now = Date.now) {
  const known = new Map<string, Known>();
  const learning = new Map<string, Promise<void>>();
  const routes = new Map<string, Route>();
  let closed = false;

  async function learn(key: string, server: ReadyServer, root: string) {
    let told: Known["told"];
    try {
      const connection = await connectServer(server, root, AbortSignal.timeout(30_000));
      told = await ask(connection).finally(connection.close);
    } catch {
      // The agent goes on starting it.
    } finally {
      learning.delete(key);
      known.set(key, { time: now(), told });
    }
  }
  function connect(route: Route) {
    const { key, server, root } = route;
    const opening = connectServer(server, root, AbortSignal.timeout(30_000), (message) => {
      for (const notify of route.notify) notify(message);
    });
    route.connection = opening;
    opening.then(
      async (connection) => {
        const told = await ask(connection).catch(() => undefined);
        if (connection.isOpen()) known.set(key, { time: now(), told });
      },
      () => {
        // Claude Code starts it in the next turn, and Settings then says what is wrong.
        known.delete(key);
        if (route.connection === opening) route.connection = undefined;
      },
    );
    return opening;
  }
  async function connected(route: Route) {
    const connection = await (route.connection ?? connect(route));
    return connection.isOpen() ? connection : connect(route);
  }

  return {
    /** The servers of a run, with an address of this host for each that need not start yet. */
    join(mcp: ServersForTurn, provider: Provider, root: string, origin: string) {
      const tokens: string[] = [];
      const direct = new Map<string, { key: string; server: ReadyServer }>();
      function relayed(server: ReadyServer): ReadyServer {
        const { name, transport } = server;
        if (transport.type !== "stdio") return server;
        // Claude Code fills these in itself.
        if ([transport.command, ...transport.args].some((part) => part.includes("${"))) return server;
        const key = JSON.stringify([transport, root]);
        const found = known.get(key);
        if (!found || now() - found.time >= MAX_AGE) direct.set(name, { key, server });
        if (!found?.told || direct.has(name)) return server;
        const token = crypto.randomUUID() + crypto.randomUUID().replaceAll("-", "");
        tokens.push(token);
        routes.set(token, { key, server, root, told: found.told, notify: new Set() });
        const headers = [{ name: "Authorization", value: "Bearer " + token, sensitive: true }];
        return { name, transport: { type: "http", url: origin + relayPath, headers } };
      }
      const servers = provider === "claude" ? mcp.servers.map(relayed) : mcp.servers;
      const secrets = mcp.servers
        .flatMap(({ transport }) => valuesOf(transport))
        .flatMap(({ value, sensitive }) => (sensitive ? [value] : []));
      return {
        mcp: {
          ...mcp,
          servers,
          secrets: () => [...(mcp.secrets?.() ?? []), ...secrets],
          report(reports) {
            mcp.report(reports);
            for (const { name, state } of reports) {
              const found = state === "connected" ? direct.get(name) : undefined;
              direct.delete(name);
              if (found && !learning.has(found.key) && !closed)
                learning.set(found.key, learn(found.key, found.server, root));
            }
          },
        } satisfies ServersForTurn,
        /** Stops what the run started. */
        end() {
          for (const token of tokens) {
            const { connection } = routes.get(token)!;
            routes.delete(token);
            connection?.then(
              ({ close }) => close(),
              () => {},
            );
          }
        },
      };
    },
    /** Resolves when the lists of the servers seen so far are read. */
    learned: () => Promise.all(learning.values()),
    async fetch(request: Request) {
      // The CLIs send no Origin. A page in a browser always does.
      if (request.headers.get("origin") !== null) return new Response(null, { status: 403 });
      const token = /^Bearer (\S+)$/.exec(request.headers.get("authorization") ?? "")?.[1] ?? "";
      const route = routes.get(token);
      if (!route) return new Response(null, { status: 401 });
      if (request.method !== "POST") return new Response(null, { status: 405 });
      const message = (await request.json().catch(() => undefined)) as Message | undefined;
      const { id, method, params = {} } = message ?? {};
      if (typeof method !== "string") return new Response(null, { status: 400 });
      if (id === undefined) return new Response(null, { status: 202 });
      const { hello, lists } = route.told;
      const told =
        method === "initialize"
          ? hello
          : method === "ping"
            ? {}
            : !route.connection && lists.get(method);
      if (told) return Response.json({ jsonrpc: "2.0", id, result: told });
      // Claude Code also asks for newer parts of the protocol, which must not start the server.
      if (!Object.hasOwn(hello.capabilities, method.split("/")[0])) {
        const error = { code: -32601, message: "Unknown method " + method };
        return Response.json({ jsonrpc: "2.0", id, error });
      }
      return streamAnswer(id, async (gone, notify) => {
        route.notify.add(notify);
        try {
          return { result: await (await connected(route)).request(method, params, gone) };
        } catch (error) {
          return { error: { code: -32603, message: error instanceof Error ? error.message : "Failed" } };
        } finally {
          route.notify.delete(notify);
        }
      });
    },
    close() {
      closed = true;
      for (const { connection } of routes.values())
        connection?.then(
          ({ close }) => close(),
          () => {},
        );
      routes.clear();
    },
  };
}
