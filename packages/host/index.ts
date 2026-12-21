import { discoverModels } from "../agents/catalog";
import { createReplies } from "./agentReplies";
import { Database } from "bun:sqlite";
import { realpathSync, statSync } from "node:fs";
import { basename, join, relative, isAbsolute, sep } from "node:path";
import { Workspace } from "../workspace";
import { availableProviders, runAgent } from "../agents";
import type { Job, Methods, State, WireEvent } from "../protocol";

type Options = {
  root: string;
  assets: string;
  database: string;
  windows?: boolean;
  stateKey?: string;
  open?: (...args: Parameters<Methods["open"]>) => Promise<boolean>;
  run?: typeof runAgent;
};

export function assetPath(dir: string, path: string) {
  const resolved = realpathSync(join(dir, path));
  const rel = relative(dir, resolved);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(resolved).isFile())
    throw Error("Invalid asset");
  return resolved;
}

export function startHost(options: Options) {
  const root = realpathSync(options.root);
  const stateKey = options.stateKey ?? root;
  const assets = realpathSync(options.assets);
  assetPath(assets, "index.html");
  const workspace = new Workspace(root);
  const db = new Database(options.database, { create: true });
  db.run("CREATE TABLE IF NOT EXISTS projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?");
  const save = db.query("INSERT OR REPLACE INTO projects VALUES (?,?)");
  const replies = new Map<string, ReturnType<typeof createReplies>>();
  const jobs = new Map<string, AbortController>();
  const token = crypto.randomUUID();
  const catalog = new Map<string, ReturnType<typeof discoverModels>>();
  const methods: {
    [M in keyof Methods]: (...args: Parameters<Methods[M]>) => Promise<ReturnType<Methods[M]>>;
  } = {
    async models(provider) {
      if (options.run || !["codex", "claude"].includes(provider)) return [];
      if (!catalog.has(provider))
        catalog.set(
          provider,
          discoverModels(provider).catch(() => []),
        );
      return catalog.get(provider)!;
    },
    async init() {
      return {
        root,
        name: basename(root) || root,
        providers: await availableProviders(),
        desktop: !!options.open,
        windows: !!options.windows,
        state: JSON.parse(load.get(stateKey)?.data ?? "null"),
      };
    },
    async persist(state: State) {
      save.run(stateKey, JSON.stringify(state));
      return true;
    },
    list: (path) => workspace.list(path),
    read: (path) => workspace.read(path),
    save: (path, text, version) => workspace.save(path, text, version),
    search: (q) => workspace.search(q),
    git: () => workspace.git(),
    diff: (p) => workspace.diff(p),
    async respond(id, requestId, reply) {
      return replies.get(id)?.respond(requestId, reply) ?? false;
    },
    async cancel(id) {
      const job = jobs.get(id);
      job?.abort();
      return !!job;
    },
    async open(target) {
      return options.open?.(target) ?? false;
    },
  };
  function run(body: Job) {
    const { id, provider, prompt, access, model, sessionId, effort } = body;
    if (
      !id ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      !["codex", "claude"].includes(provider) ||
      !["read-only", "workspace-write"].includes(access)
    )
      throw Error("Invalid job");
    if (jobs.has(id)) throw Error("This thread is already working");
    const job = new AbortController();
    jobs.set(id, job);
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: WireEvent) => {
          if (!closed) controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
        };
        const channel = createReplies(job.signal, send);
        replies.set(id, channel);
        void (options.run ?? runAgent)(
          {
            cwd: root,
            ask: channel.ask,
            images: body.images,
            provider,
            prompt,
            access,
            effort,
            model: model || undefined,
            sessionId,
            signal: job.signal,
          },
          send,
        )
          .then(() =>
            send(job.signal.aborted ? { type: "error", value: "Stopped" } : { type: "end", value: "" }),
          )
          .catch((e) =>
            send({ type: "error", value: job.signal.aborted ? "Stopped" : String(e.message || e) }),
          )
          .finally(() => {
            channel.close();
            replies.delete(id);
            jobs.delete(id);
            if (!closed) controller.close();
          });
      },
      cancel() {
        closed = true;
        job.abort();
      },
    });
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  }
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    maxRequestBodySize: 32 * 1024 * 1024,
    async fetch(req, server): Promise<Response> {
      const url = new URL(req.url);
      const host = "127.0.0.1:" + server.port;
      if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
      if (req.method === "GET") {
        try {
          const path = assetPath(
            assets,
            url.pathname === "/" ? "index.html" : decodeURIComponent(url.pathname.slice(1)),
          );
          return new Response(Bun.file(path), {
            headers: {
              "Cache-Control": "no-store",
              "X-Content-Type-Options": "nosniff",
              "Referrer-Policy": "same-origin",
              "Content-Security-Policy":
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
            },
          });
        } catch {
          return new Response(null, { status: 404 });
        }
      }
      // WebView2 can omit Origin on a same-origin POST. Require its Fetch Metadata then.
      const origin = req.headers.get("origin");
      const local =
        origin === "http://" + host ||
        ((origin === null || origin === "null") && req.headers.get("sec-fetch-site") === "same-origin");
      if (req.method !== "POST" || req.headers.get("authorization") !== "Bearer " + token || !local)
        return new Response(null, { status: 403 });
      try {
        server.timeout(req, 0);
        const method = url.pathname.slice(5);
        if (!url.pathname.startsWith("/api/")) throw Error("Unknown request");
        const args = await req.json();
        if (method === "run") return run(args);
        if (!Object.hasOwn(methods, method) || !Array.isArray(args)) throw Error("Unknown method");
        const result = await Reflect.apply(methods[method as keyof Methods], methods, args);
        return Response.json(result);
      } catch (error) {
        return new Response(error instanceof Error ? error.message : "Bad request", { status: 400 });
      }
    },
  });
  const origin = "http://127.0.0.1:" + server.port;
  return {
    origin,
    url: origin + "/#" + token,
    close() {
      for (const job of jobs.values()) job.abort();
      server.stop(true);
      db.close();
    },
  };
}
