import { discoverModels } from "../agents/catalog";
import { createReplies } from "./agentReplies";
import { Database } from "bun:sqlite";
import { createConnect, type WindowDirectory } from "../connect";
import { realpathSync, statSync } from "node:fs";
import { basename, join, relative, isAbsolute, sep } from "node:path";
import { Workspace } from "../workspace";
import { fetchRemote, resolveWorktree, worktrees } from "../workspace/worktrees";
import { issueMethods } from "../issues";
import { terminalServer, profiles } from "./terminal";
import { keepAwake } from "./awake";
import { preferenceStore } from "./preferences";
import { resolvePreferences } from "../preferences";
import { projectNavigation } from "./projectNavigation";
import { github, sourceControl } from "../github";
import { pulls, pull, pullFiles } from "../pulls";
import { availableProviders, runAgent } from "../agents";
import { isRunAccess } from "../agents/access";
import type { Job, Methods, State, WireEvent } from "../protocol";
import { history } from "./history";
import { changes, snapshot } from "./checkpoints";

export type HostOptions = {
  connect?: {
    directory?: WindowDirectory;
    ports?: string;
    account?: import("../connect/account").AccountSource;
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
  /** startIn is the saved folder where Add Project begins, or empty for the current project. */
  open?: (target: Parameters<Methods["open"]>[0], startIn: string) => Promise<boolean>;
  setTitle?: (title: string) => void;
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
  const identity = statSync(root, { bigint: true });
  const stateKey = options.stateKey ?? root;
  const openWorktree = stateKey === root ? options.openWorktree : undefined;
  const assets = realpathSync(options.assets);
  assetPath(assets, "index.html");
  const workspace = new Workspace(root);
  function validateCheckout() {
    const current = statSync(root, { bigint: true });
    if (
      !current.isDirectory() ||
      current.dev !== identity.dev ||
      current.ino !== identity.ino ||
      realpathSync(root) !== root
    )
      throw Error("Workspace directory changed. Reopen the project.");
  }
  let search: AbortController | undefined;
  const db = new Database(options.database, { create: true });
  const preferences = preferenceStore(db, root, stateKey);
  db.run("CREATE TABLE IF NOT EXISTS projects(root TEXT PRIMARY KEY, data TEXT NOT NULL)");
  const load = db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?");
  const save = db.query("INSERT OR REPLACE INTO projects VALUES (?,?)");
  db.run(
    "CREATE TABLE IF NOT EXISTS worktreeLinks(root TEXT PRIMARY KEY, source TEXT NOT NULL, thread TEXT NOT NULL, draft TEXT)",
  );
  const worktreeOrigin = db.query<{ source: string; draft: string | null }, [string]>(
    "SELECT source,draft FROM worktreeLinks WHERE root=?",
  );
  const linkedCheckouts = db.query<{ root: string }, [string, string]>(
    "SELECT root FROM worktreeLinks WHERE source=? AND thread=?",
  );
  let pendingDraft = openWorktree ? (worktreeOrigin.get(root)?.draft ?? undefined) : undefined;
  // Only offer the last saved user request. Never serialize a thread, title, provider output,
  // draft, attachment, or recovery data. Restrict eligible requests to short, plain prose.
  function worktreeContext(thread?: string) {
    if (!thread || typeof thread !== "string") return;
    const state: State | null = JSON.parse(load.get(stateKey)?.data ?? "null");
    if (!state || state.current !== thread) return;
    const source = state.threads.find((item) => item.id === thread);
    const text = source?.messages.findLast((message) => message.role === "user")?.text;
    if (
      !text ||
      text.length > 500 ||
      !/^[\p{L} ,.!?'’\-]+$/u.test(text) ||
      /[\p{L}\-]{20}|password|passphrase|passcode|secret|token|key|auth|bearer|session|credential|cookie|login|private|mnemonic|seed phrase|one.time|pin\b/iu.test(
        text,
      ) ||
      state.threads.some((item) => item.sessionId && text.includes(item.sessionId))
    )
      return;
    return { thread, text };
  }
  const journal = history(db, stateKey, workspace);
  const recovered = journal.recoverCheckpoints(root);
  const replies = new Map<string, ReturnType<typeof createReplies>>();
  let stopping: Promise<void> | undefined;
  function requireOpen() {
    if (stopping) throw Error("Workspace closed");
  }
  const writers = new Set<(event: WireEvent) => void>();
  const jobs = new Map<string, AbortController>();
  let releaseAwake: (() => void) | undefined;
  function syncAwake() {
    const wanted = !stopping && jobs.size > 0 && resolvePreferences(preferences.read()).keepAwake;
    if (wanted) releaseAwake ??= keepAwake();
    else {
      releaseAwake?.();
      releaseAwake = undefined;
    }
  }
  const connections =
    options.connect &&
    createConnect(db, stateKey, {
      ...options.connect,
      activity: () => jobs.size,
    });
  const accountOrigin = options.connect?.account?.origin;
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
      if (!args.length) return preferences.read();
      const next = preferences.update(...args);
      syncAwake();
      return next;
    },
    checkProviders: availableProviders,
    sourceControl,
    async fetchRemote() {
      await fetchRemote(root);
      return workspace.git();
    },
    async forgetThread(id) {
      if (jobs.has(id)) throw Error("Stop this thread before deleting it.");
      journal.forget(id);
      return true;
    },
    async windowTitle(title) {
      if (typeof title !== "string") throw Error("Invalid title");
      options.setTitle?.(title.slice(0, 300));
      return !!options.setTitle;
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
      await recovered;
      const providers = await availableProviders();
      requireOpen();
      const state = journal.recover(JSON.parse(load.get(stateKey)?.data ?? "null"));
      return {
        preferences: preferences.read(),
        newThread: startThread,
        root,
        name: basename(root) || root,
        providers,
        desktop: !!options.open,
        worktrees: !!openWorktree,
        terminalProfiles: options.terminal ? profiles : [],
        windows: !!options.windows,
        state,
        activeTurns: journal.activeTurns(),
        worktreeDraft: state ? undefined : pendingDraft,
      };
    },
    async persist(state: State) {
      db.transaction(() => {
        save.run(stateKey, JSON.stringify(state));
        if (pendingDraft) db.run("UPDATE worktreeLinks SET draft=NULL WHERE root=?", [root]);
        journal.acknowledge(state);
      })();
      pendingDraft = undefined;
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
    async previewCheckpoint(...args) {
      validateCheckout();
      return journal.previewCheckpoint(...args);
    },
    async forgetPendingRestore(...args) {
      validateCheckout();
      return journal.forgetPendingRestore(...args);
    },
    async restoreCheckpoint(...args) {
      validateCheckout();
      return journal.restoreCheckpoint(...args);
    },
    async rewindThread(...args) {
      await recovered;
      requireOpen();
      validateCheckout();
      return journal.rewindThread(...args);
    },
    list: (path) => workspace.list(path),
    explore: (path) => workspace.explore(path),
    findPaths: (query) => workspace.findPaths(query),
    files: () => workspace.files(),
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
    async worktrees(thread) {
      if (!openWorktree) throw Error("Worktrees require the built-in workbench.");
      const catalog = await worktrees(root);
      requireOpen();
      const source = worktreeOrigin.get(root)?.source;
      const linked = new Set(linkedCheckouts.all(root, thread ?? "").map((row) => row.root));
      for (const tree of catalog.trees) {
        if (tree.path === source) tree.link = "Source checkout";
        else if (linked.has(tree.path)) tree.link = "From this thread";
      }
      return { ...catalog, context: worktreeContext(thread) };
    },
    async openWorktree(request) {
      if (!openWorktree) throw Error("Worktrees require the built-in workbench.");
      const context = request.kind === "create" ? request.context : undefined;
      const reviewed = context && worktreeContext(context.thread);
      if (context !== undefined && (!reviewed || reviewed.text !== context.text))
        throw Error("The request changed or is unavailable. Refresh and review the context again.");
      const target = await resolveWorktree(root, request, resolvePreferences(preferences.read()));
      requireOpen();
      if (reviewed && !load.get(target)) {
        db.run("INSERT INTO worktreeLinks(root,source,thread,draft) VALUES(?,?,?,?)", [
          target,
          root,
          reviewed.thread,
          reviewed.text,
        ]);
      }
      return openWorktree(target);
    },
    diff: (p, scope, from) => workspace.diff(p, scope, from),
    indexIndentation: (p) => workspace.indexIndentation(p),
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
      return (
        options.open?.(target, resolvePreferences(preferences.read(), "device").addProjectFolder) ??
        false
      );
    },
  };
  function streamResponse(stream: ReadableStream<Uint8Array>) {
    return new Response(stream, {
      headers: { "Content-Type": "application/x-ndjson", "Cache-Control": "no-store" },
    });
  }
  function run(body: Job) {
    const { id, provider, prompt, access, model, sessionId, effort } = body;
    if (
      !id ||
      typeof prompt !== "string" ||
      !prompt.trim() ||
      !["codex", "claude"].includes(provider) ||
      !isRunAccess(access)
    )
      throw Error("Invalid job");
    if (jobs.has(id)) throw Error("This thread is already working");
    const turn = journal.start(body);
    const job = new AbortController();
    jobs.set(id, job);
    syncAwake();
    let closed = false;
    let finish: (event: WireEvent) => void;
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        const send = (event: WireEvent) => {
          if (!closed) {
            try {
              controller.enqueue(new TextEncoder().encode(JSON.stringify(event) + "\n"));
            } catch {
              closed = true;
            }
          }
        };
        finish = (event) => {
          writers.delete(finish);
          send(event);
          if (!closed) controller.close();
          closed = true;
        };
        writers.add(finish);
        let messageRecorded = false;
        const emit = (event: WireEvent) => {
          turn.append(event);
          // Recorded for rewinds only, so a live stream still equals its replay.
          if (event.type === "cursor") messageRecorded = true;
          else send(event);
        };
        const channel = createReplies(job.signal, emit);
        replies.set(id, channel);
        const capture = () => snapshot(root, workspace, job.signal).catch(() => null);
        async function execute() {
          let before = null;
          let result: WireEvent = { type: "end", value: "" };
          try {
            const report = (
              status: "running" | "completed" | "failed" | "interrupted",
              name: string,
              detail?: string,
            ) => {
              if (body.prepareWorkspace !== true) return;
              emit({
                type: "tool",
                value: {
                  id: "workspace-preparation:" + turn.id,
                  name,
                  status,
                  ...(detail ? { detail } : {}),
                  ...(status === "completed" ? { output: "Workspace preparation completed." } : {}),
                },
              });
            };
            const cancel = () => report("interrupted", "Workspace preparation cancelled");
            report("running", "Preparing workspace");
            job.signal.addEventListener("abort", cancel, { once: true });
            try {
              await recovered;
              job.signal.throwIfAborted();
              validateCheckout();
              if (access !== "read-only") {
                const baseline = await capture();
                job.signal.throwIfAborted();
                // Directory identity may change while reading the baseline.
                validateCheckout();
                if (baseline) turn.baseline(baseline);
                before = baseline;
              }
              report("completed", "Preparing workspace");
            } catch (error) {
              if (!job.signal.aborted)
                report(
                  "failed",
                  "Workspace preparation failed",
                  error instanceof Error ? error.message : String(error),
                );
              throw error;
            } finally {
              job.signal.removeEventListener("abort", cancel);
            }
            await (options.run ?? runAgent)(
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
                resumeSessionAt: body.resumeSessionAt,
                signal: job.signal,
              },
              emit,
            );
          } catch (e) {
            result = { type: "error", value: e instanceof Error ? e.message : String(e) };
          }
          channel.close();
          const after = before
            ? await snapshot(root, workspace, AbortSignal.timeout(4500)).catch(() => null)
            : null;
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
          if (job.signal.aborted) result = { type: "error", value: "Stopped", stoppedByUser: true };
          result = {
            ...result,
            startedAt: turn.startedAt,
            finishedAt: Date.now(),
            ...(messageRecorded ? { messageRecorded } : {}),
          };
          turn.finish(
            result,
            job.signal.aborted ? "interrupted" : result.type === "end" ? "completed" : "failed",
            review.coverage,
            review.files,
          );
          finish(result);
        }
        void execute()
          .catch((e) => finish({ type: "error", value: String(e) }))
          .finally(() => {
            channel.close();
            replies.delete(id);
            jobs.delete(id);
            syncAwake();
          });
      },
      cancel() {
        writers.delete(finish);
        closed = true;
        // The stream is a subscriber. Only the stop RPC or host shutdown cancels a provider.
      },
    });
    return streamResponse(stream);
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
                "default-src 'self'; style-src 'self' 'unsafe-inline'; worker-src 'self' blob:; font-src 'self' data:; frame-ancestors 'none'; base-uri 'none'; form-action 'none'" +
                (options.terminal ? `; connect-src 'self' ws://${host}` : "") +
                // The W Connect account page and the signed-in avatar. Clerk never runs here.
                (accountOrigin
                  ? `; img-src 'self' data: blob: https://img.clerk.com; frame-src ${accountOrigin}`
                  : "; img-src 'self' data: blob:"),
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
        requireOpen();
        if (method === "run") return run(args);
        if (method === "follow") return streamResponse(journal.follow(args.id, args.turnId));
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
      if (stopping) return stopping;
      search?.abort();
      connections?.close();
      terminals.close();
      for (const job of jobs.values()) job.abort();
      const interruption = journal.close();
      for (const finish of writers) finish(interruption);
      db.close();
      // Let connected clients receive their terminal event before closing sockets.
      stopping = server.stop();
      syncAwake();
      const force = setTimeout(() => void server.stop(true), 1500);
      force.unref();
      void stopping.finally(() => clearTimeout(force));
      return stopping;
    },
  };
}
