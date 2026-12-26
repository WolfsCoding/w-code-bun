import { Effect, Exit, RcMap, Scope } from "effect";
import { redactor, type ServersForTurn } from "@w-code/agents/mcp";
import type { ToolCall } from "@w-code/agents/toolCalls";
import type { ReadyServer } from "@w-code/mcp";
import { appPage, appUri, callableByApp, claudeName } from "@w-code/mcp/app";
import { McpClient, mcpClientLayer, type McpSession } from "@w-code/mcp/client";
import type { AppLink, AppView } from "@w-code/contracts/frame";
import type { FrameStore } from "../pages/frames";

type Place = { thread: string; project: string | undefined; root: string };
type StoredApp = AppView & Omit<Place, "thread"> & { server: string; address: string; csp: unknown };
type Tool = {
  name: string;
  title?: string;
  annotations?: { title?: string; readOnlyHint?: boolean };
  _meta?: unknown;
};
type Entry = {
  connection: McpSession;
  tools: Effect.Effect<Tool[], Error>;
  reset: Effect.Effect<void>;
};

const maxCall = 5 * 1024 * 1024;
const minute = 60_000;

/** What makes a server the same one after its settings changed. */
const addressOf = ({ transport }: ReadyServer) =>
  transport.type === "stdio" ? JSON.stringify([transport.command, transport.args]) : transport.url;

/**
 * The apps of MCP servers. The CLIs pass on what a tool returned but not the page its server has
 * for it, so the host connects to the server itself. An app reaches its own server only.
 */
export function mcpApps(
  frames: FrameStore,
  serversOf: (project: string | undefined) => Promise<ServersForTurn | undefined>,
) {
  const withoutApps = new Set<string>();
  const keyOf = (server: ReadyServer, root: string) => JSON.stringify([server.transport, root]);
  const scope = Scope.makeUnsafe();
  const shutdown = new AbortController();
  const listTools = Effect.fn("McpApps.listTools")(function* (connection: McpSession) {
    const tools: Tool[] = [];
    let cursor: unknown;
    for (let page = 0; page < 20; page++) {
      const params = cursor ? { cursor } : {};
      const answer = yield* connection.request("tools/list", params).pipe(Effect.timeout(15_000));
      if (Array.isArray(answer.tools)) tools.push(...(answer.tools as Tool[]));
      cursor = answer.nextCursor;
      if (!cursor) break;
    }
    return tools;
  });
  // Each borrower holds a reference until its operation finishes. A cancelled lookup cannot
  // tear down the session of a second app using the same server and checkout.
  const pool = Effect.runSync(
    Effect.gen(function* () {
      const client = yield* McpClient;
      return yield* RcMap.make({
        idleTimeToLive: 5 * minute,
        lookup: Effect.fn("McpApps.connect")(function* (key: string) {
          const [transport, root]: [ReadyServer["transport"], string] = JSON.parse(key);
          const connection = yield* client
            .connect({ name: "app", transport }, root)
            .pipe(Effect.timeout(15_000));
          const [tools, reset] = yield* Effect.cachedInvalidateWithTTL(listTools(connection), Infinity);
          return { connection, tools, reset };
        }),
      });
    }).pipe(Scope.provide(scope), Effect.provide(mcpClientLayer)),
  );

  function using<A>(server: ReadyServer, root: string, work: (entry: Entry) => Effect.Effect<A, Error>) {
    const key = keyOf(server, root);
    const get = RcMap.get(pool, key).pipe(Effect.tapError(() => RcMap.invalidate(pool, key)));
    return Effect.scoped(
      Effect.gen(function* () {
        let entry = yield* get;
        if (!entry.connection.isOpen()) {
          yield* RcMap.invalidate(pool, key);
          entry = yield* get;
        }
        return yield* work(entry);
      }),
    );
  }
  const toolOf = Effect.fn("McpApps.toolOf")(function* (entry: Entry, name: string) {
    const find = entry.tools.pipe(
      Effect.map((tools) => tools.find((tool) => tool.name === name || claudeName(tool.name) === name)),
      Effect.tapError(() => entry.reset),
    );
    const found = yield* find;
    if (found) return found;
    yield* entry.reset;
    return yield* find;
  });

  function stored(id: unknown) {
    const app = typeof id === "string" ? frames.app<StoredApp>(id) : undefined;
    if (!app) throw Error("This app no longer exists.");
    return app;
  }
  /** Works with an app's server as it is set up now, and lets no secret of it out. */
  async function withServer<T>(
    id: unknown,
    work: (entry: Entry) => Effect.Effect<T, Error>,
  ): Promise<T> {
    const app = stored(id);
    const mcp = await serversOf(app.project);
    const server = mcp?.servers.find((item) => item.name === app.server);
    if (!mcp || !server || addressOf(server) !== app.address)
      throw Error(`${app.server} is not set up as it was when this app was opened.`);
    const clean = redactor({ servers: mcp.servers });
    try {
      return JSON.parse(
        clean(
          JSON.stringify(
            await Effect.runPromise(using(server, app.root, work), { signal: shutdown.signal }),
          ),
        ),
      );
    } catch (error) {
      throw Error(clean(error instanceof Error ? error.message : String(error)));
    }
  }

  return {
    /** Keeps the app that shows this call, if its tool has one. */
    async find(
      call: ToolCall,
      mcp: ServersForTurn,
      { thread, project, root }: Place,
      stopped: AbortSignal,
    ): Promise<AppLink | undefined> {
      const server = mcp.servers.find((item) => item.name === call.server);
      if (!server) return;
      const key = keyOf(server, root);
      if (withoutApps.has(key)) return;
      stopped.throwIfAborted();
      const signal = AbortSignal.any([stopped, shutdown.signal, AbortSignal.timeout(20_000)]);
      const work = using(server, root, (entry) =>
        Effect.gen(function* () {
          const tool = yield* toolOf(entry, call.tool);
          if (!(yield* entry.tools).some(({ _meta }) => appUri(_meta))) withoutApps.add(key);
          const uri = appUri(tool?._meta);
          if (!tool || !uri) return;
          const { contents } = yield* entry.connection.request("resources/read", { uri });
          const page = appPage(contents, uri);
          return page && { ...page, title: tool.title || tool.annotations?.title || tool.name };
        }),
      );
      const page = await Effect.runPromise(work, { signal }).catch((failure) => {
        signal.throwIfAborted();
        throw failure;
      });
      signal.throwIfAborted();
      if (!page) return;
      const { html, title, csp, border } = page;
      const clean = redactor({ servers: mcp.servers, typed: mcp.secrets });
      const { input, result } = call;
      const app: StoredApp = {
        ...{ server: call.server, address: addressOf(server), project, root },
        ...{ input, result, csp, border },
      };
      const text = clean(JSON.stringify(app));
      if (text.length > maxCall) return;
      return { id: frames.add(thread, clean(html), text), server: call.server, title: clean(title) };
    },
    async openApp(id: string): Promise<AppView> {
      const { input, result, border } = stored(id);
      return { input, result, border };
    },
    async callAppTool(id: string, name: string, input: object, allowed: boolean) {
      if (typeof name !== "string" || !input || typeof input !== "object") throw Error("Invalid call");
      return withServer<{ result: object } | { ask: string }>(id, (entry) =>
        Effect.gen(function* () {
          const tool = yield* toolOf(entry, name);
          if (tool?.name !== name || !callableByApp(tool._meta))
            return yield* Effect.fail(Error("This app cannot call that tool."));
          if (tool.annotations?.readOnlyHint !== true && allowed !== true)
            return { ask: tool.title || tool.annotations?.title || name };
          const params = { name, arguments: input };
          const result = yield* entry.connection
            .request("tools/call", params)
            .pipe(Effect.timeout(5 * minute));
          return { result };
        }),
      );
    },
    async readAppResource(id: string, uri: string): Promise<object> {
      if (typeof uri !== "string") throw Error("Invalid address");
      return withServer(id, (entry) =>
        entry.connection.request("resources/read", { uri }).pipe(Effect.timeout(minute)),
      );
    },
    close() {
      shutdown.abort();
      return Effect.runPromise(Scope.close(scope, Exit.void));
    },
  };
}
