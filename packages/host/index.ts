import { discoverModels } from "../agents/catalog";
import { createReplies } from "./agentReplies";
import { Database } from "bun:sqlite";
import { createConnect, type WindowDirectory } from "../connect";
import { realpathSync, statSync } from "node:fs";
import { basename, join, relative, isAbsolute, sep } from "node:path";
import { Workspace } from "../workspace";
import { resolveWorktree, worktrees } from "../workspace/worktrees";
import { issueMethods } from "../issues";
import { terminalServer, profiles } from "./terminal";
import { preferenceStore } from "./preferences";
import { projectNavigation } from "./projectNavigation";
import { github } from "../github";
import { pulls, pull, pullFiles } from "../pulls";
import { availableProviders, runAgent } from "../agents";
import type { Job, Methods, State, WireEvent } from "../protocol";
import { history } from "./history";
import { changes, snapshot } from "./checkpoints";

export type HostOptions = {
  connect?: {
    directory?: WindowDirectory;
    ports?: string;
    account?: import("../connect/account").RelayReader;
  };
  terminal?: boolean;
  root: string;
  assets: string;
  database: string;
  windows?: boolean;
  revealEntry?: (absolutePath: string) => void;
  stateKey?: string;
  openRecent?: (folder: string, newThread: boolean) => void;
  newThread?: boolean;
  open?: (...args: Parameters<Methods["open"]>) => Promise<boolean>;
  openWorktree?: (path: string) => { url?: string };
  run?: typeof runAgent;
};

export function assetPath(dir: string, path: string) {
  const resolved = realpathSync(join(dir, path));
  const rel = relative(dir, resolved);
  if (rel === ".." || rel.startsWith(".." + sep) || isAbsolute(rel) || !statSync(resolved).isFile())
    throw Error("Invalid asset");
  return resolved;
}

export function startHost(options: HostOptions) {
  const root = realpathSync(options.root);
  const stateKey = options.stateKey ?? root;
  const openWorktree = stateKey === root ? options.openWorktree : undefined;
  const assets = realpathSync(options.assets);
  assetPath(assets, "index.html");
  const workspace = new Workspace(root);
  let search: AbortController | undefined;
  const db = new Database(options.database, { create: true });
  const preferences = preferenceStore(db, root, stateKey);
  db.run("CREATE TABLE IF NOT EXISTS projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?");
  const save = db.query("INSERT OR REPLACE INTO projects VALUES (?,?)");
  const journal = history(db, stateKey, workspace);
  const replies = new Map<string, ReturnType<typeof createReplies>>();
  const jobs = new Map<string, AbortController>();
  const connections =
    options.connect &&
    createConnect(db, stateKey, {
      ...options.connect,
      activity: () => jobs.size,
    });
  const token = crypto.randomUUID();
  let newThread = options.newThread;
  const catalog = new Map<string, ReturnType<typeof discoverModels>>();
  const terminals = terminalServer(root, token);
  const methods: {
    [M in keyof Methods]: (...args: Parameters<Methods[M]>) => Promise<ReturnType<Methods[M]>>;
  } = {
    ...issueMethods(root),
    async connect(action) {
      if (!connections) throw Error("W Connect is unavailable in this frontend.");
      return connections.connect(action);
    },
    async preferences(...args) {
      return args.length ? preferences.update(...args) : preferences.read();
    },
    async models(provider) {
      if (options.run || !["codex", "claude"].includes(provider)) return [];
      if (!catalog.has(provider))
        catalog.set(
          provider,
          discoverModels(provider).catch(() => []),
        );
      return catalog.get(provider)!;
    },
    ...projectNavigation(db, root, stateKey === root ? options.openRecent : undefined),
    async init() {
      const startThread = newThread;
      newThread = false;
      return {
        preferences: preferences.read(),
        newThread: startThread,
        root,
        name: basename(root) || root,
        providers: await availableProviders(),
        desktop: !!options.open,
        worktrees: !!openWorktree,
        terminalProfiles: options.terminal ? profiles : [],
        windows: !!options.windows,
        state: journal.recover(JSON.parse(load.get(stateKey)?.data ?? "null")),
      };
    },
    async persist(state: State) {
      db.transaction(() => {
        save.run(stateKey, JSON.stringify(state));
        journal.acknowledge(state);
      })();
      return true;
    },
    async turns(thread) {
      return journal.turns(thread);
    },
    async turnEvents(thread, turn, after) {
      return journal.turnEvents(thread, turn, after);
    },
    async turnChanges(thread, turn) {
      return journal.turnChanges(thread, turn);
    },
    restoreFile: journal.restoreFile,
    list: (path) => workspace.list(path),
    explore: (path) => workspace.explore(path),
    findPaths: (query) => workspace.findPaths(query),
    changeEntry: (operation) => workspace.changeEntry(operation),
    async revealEntry(path) {
      if (!options.revealEntry) throw Error("Reveal is only available on desktop");
      options.revealEntry(workspace.existingEntry(path));
      return true;
    },
    read: (path) => workspace.read(path),
    save: (path, text, version) => workspace.save(path, text, version),
    search: (q) => workspace.search(q),
    searchContents(options) {
      search?.abort();
      search = new AbortController();
      return workspace.searchContents(options, search.signal);
    },
    git: () => workspace.git(),
    async worktrees() {
      if (!openWorktree) throw Error("Worktrees require the built-in workbench.");
      return worktrees(root);
    },
    async openWorktree(request) {
      if (!openWorktree) throw Error("Worktrees require the built-in workbench.");
      return openWorktree(await resolveWorktree(root, request));
    },
    diff: (p, scope, from) => workspace.diff(p, scope, from),
    gitAction: (action) => workspace.gitAction(action),
    async respond(id, requestId, reply) {
      return replies.get(id)?.respond(requestId, reply) ?? false;
    },
    pulls: async (filters, after) => pulls(await github(root), filters, after),
    pull: async (ref) => pull(await github(root), ref),
    pullFiles: async (ref, page) => pullFiles(await github(root), ref, page),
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
    const turn = journal.start(body);
    const job = new AbortController();
    jobs.set(id, job);
    let closed = false;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: WireEvent) => {
          if (!closed) controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
        };
        const emit = (event: WireEvent) => { turn.append(event);send(event); };
        const channel=createReplies(job.signal,emit);
        replies.set(id,channel);
        const capture = () => snapshot(root, workspace, job.signal).catch(() => null);
        async function execute() {
          const before = access === "workspace-write" ? await capture() : null;
          let result: WireEvent = { type: "end", value: "" };
          try {
            job.signal.throwIfAborted();
            await (options.run ?? runAgent)(
              {
                cwd: root, ask: channel.ask, images:body.images,
                provider,
                prompt,
                access,
                effort,
                model: model || undefined,
                sessionId,
                signal: job.signal,
              },
              emit,
            );
          } catch (e) {
            result = { type: "error", value: e instanceof Error ? e.message : String(e) };
          }
          channel.close();
          const after = before ? await snapshot(root, workspace, AbortSignal.timeout(4500)).catch(()=>null) : null;
          const review =
            before && after
              ? changes(before, after)
              : {
                  coverage:
                    access === "read-only"
                      ? "Read-only turn."
                      : "Checkpoint unavailable or interrupted. Only Git workspaces are supported.",
                  files: [],
                };
          if (job.signal.aborted) result = { type: "error", value: "Stopped" };
          turn.finish(
            result,
            job.signal.aborted ? "interrupted" : result.type === "end" ? "completed" : "failed",
            review.coverage,
            review.files,
          );
          send(result);
        }
        void execute()
          .catch((e) => send({ type: "error", value: String(e) }))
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
    websocket: terminals.websocket,
    async fetch(req, server): Promise<Response | undefined> {
      const url = new URL(req.url);
      const host = "127.0.0.1:" + server.port;
      if (req.headers.get("host") !== host) return new Response(null, { status: 403 });
      if (url.pathname === "/api/terminal") {
        if (
          options.terminal &&
          req.method === "GET" &&
          req.headers.get("origin") === "http://" + host &&
          server.upgrade(req, { data: {} })
        )
          return;
        return new Response(null, { status: 403 });
      }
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
                "default-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
                (options.terminal ? `; connect-src 'self' ws://${host}` : ""),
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
      search?.abort();
      connections?.close();
      terminals.close();
      for (const job of jobs.values()) job.abort();
      journal.close();
      server.stop(true);
      db.close();
    },
  };
}
