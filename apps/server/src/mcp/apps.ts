import { redactor, type ServersForTurn } from "@w-code/agents/mcp";
import type { ToolCall } from "@w-code/agents/toolCalls";
import type { ReadyServer } from "@w-code/mcp";
import { appPage, appUri, callableByApp, claudeName } from "@w-code/mcp/app";
import { connectServer, type Connection } from "@w-code/mcp/client";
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
type Entry = { ready: Promise<Connection>; tools?: Promise<Tool[]>; idle?: Timer; users: number };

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
  const entries = new Map<string, Entry>();
  const withoutApps = new Set<string>();
  const keyOf = (server: ReadyServer, root: string) => JSON.stringify([server.transport, root]);

  function drop(key: string, entry: Entry) {
    if (entries.get(key) === entry) entries.delete(key);
    clearTimeout(entry.idle);
    entry.ready.then(
      (connection) => connection.close(),
      () => {},
    );
  }
  const isOpen = (entry: Entry) =>
    entry.ready.then(
      (connection) => connection.isOpen(),
      () => false,
    );
  async function using<T>(server: ReadyServer, root: string, work: (entry: Entry) => Promise<T>) {
    const key = keyOf(server, root);
    let entry = entries.get(key);
    // It can have stopped since its last use.
    if (entry && !(await isOpen(entry))) {
      drop(key, entry);
      entry = entries.get(key);
    }
    if (!entry) {
      entry = { ready: connectServer(server, root, AbortSignal.timeout(15_000)), users: 0 };
      entries.set(key, entry);
    }
    clearTimeout(entry.idle);
    entry.users++;
    try {
      await entry.ready;
      return await work(entry);
    } finally {
      entry.users--;
      if (!(await isOpen(entry))) drop(key, entry);
      else if (!entry.users && entries.get(key) === entry) {
        entry.idle = setTimeout(drop, 5 * minute, key, entry);
        entry.idle.unref();
      }
    }
  }
  async function listTools(entry: Entry) {
    const connection = await entry.ready;
    const tools: Tool[] = [];
    let cursor: unknown;
    for (let page = 0; page < 20; page++) {
      const params = cursor ? { cursor } : {};
      const answer = await connection.request("tools/list", params, AbortSignal.timeout(15_000));
      if (Array.isArray(answer.tools)) tools.push(...(answer.tools as Tool[]));
      cursor = answer.nextCursor;
      if (!cursor) break;
    }
    return tools;
  }
  async function toolOf(entry: Entry, name: string) {
    const find = async () =>
      (await (entry.tools ??= listTools(entry))).find(
        (tool) => tool.name === name || claudeName(tool.name) === name,
      );
    try {
      const found = await find();
      if (found) return found;
      entry.tools = undefined;
      return await find();
    } catch (error) {
      entry.tools = undefined;
      throw error;
    }
  }

  function stored(id: unknown) {
    const app = typeof id === "string" ? frames.app<StoredApp>(id) : undefined;
    if (!app) throw Error("This app no longer exists.");
    return app;
  }
  /** Works with an app's server as it is set up now, and lets no secret of it out. */
  async function withServer<T>(id: unknown, work: (entry: Entry) => Promise<T>): Promise<T> {
    const app = stored(id);
    const mcp = await serversOf(app.project);
    const server = mcp?.servers.find((item) => item.name === app.server);
    if (!mcp || !server || addressOf(server) !== app.address)
      throw Error(`${app.server} is not set up as it was when this app was opened.`);
    const clean = redactor({ servers: mcp.servers });
    try {
      return JSON.parse(clean(JSON.stringify(await using(server, app.root, work))));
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
      const signal = AbortSignal.any([stopped, AbortSignal.timeout(20_000)]);
      const work = using(server, root, async (entry) => {
        const tool = await toolOf(entry, call.tool);
        if (!(await entry.tools)?.some(({ _meta }) => appUri(_meta))) withoutApps.add(key);
        const uri = appUri(tool?._meta);
        if (!tool || !uri) return;
        const { contents } = await (await entry.ready).request("resources/read", { uri }, signal);
        const page = appPage(contents, uri);
        return page && { ...page, title: tool.title || tool.annotations?.title || tool.name };
      });
      // A turn that stops does not wait for the server.
      const gone = Promise.withResolvers<never>();
      signal.addEventListener("abort", () => gone.reject(signal.reason), { once: true });
      const page = await Promise.race([work, gone.promise]);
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
      return withServer(id, async (entry): Promise<{ result: object } | { ask: string }> => {
        const tool = await toolOf(entry, name);
        if (tool?.name !== name || !callableByApp(tool._meta))
          throw Error("This app cannot call that tool.");
        if (tool.annotations?.readOnlyHint !== true && allowed !== true)
          return { ask: tool.title || tool.annotations?.title || name };
        const params = { name, arguments: input };
        const signal = AbortSignal.timeout(5 * minute);
        return { result: await (await entry.ready).request("tools/call", params, signal) };
      });
    },
    async readAppResource(id: string, uri: string): Promise<object> {
      if (typeof uri !== "string") throw Error("Invalid address");
      return withServer(id, async (entry) =>
        (await entry.ready).request("resources/read", { uri }, AbortSignal.timeout(minute)),
      );
    },
    close() {
      for (const [key, entry] of entries) drop(key, entry);
    },
  };
}
