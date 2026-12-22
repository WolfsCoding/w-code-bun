import { packLanguageWorker } from "./pack" with { type: "macro" };
import asset from "../generated/typescript-worker.gz" with { type: "file" };
import type { Doc, LanguageService } from "../protocol";
import { filesEpoch, projectFiles, registerService } from "../services";
import type { Calls, Reply, Request } from "./messages";

packLanguageWorker();

const script = /\.[cm]?[jt]sx?$/i;
// The compiler names files by absolute path with forward slashes.
const rootOf = (workspace: string) =>
  workspace ? workspace.replaceAll("\\", "/").replace(/\/+$/, "") : "/workspace";
const absolute = (root: string, path: string) =>
  root + "/" + path.replaceAll("\\", "/").replace(/^\/+/, "");
/** The path the editor knows a file of the workspace by. */
function local(doc: Doc, file: string) {
  const root = rootOf(doc.workspace);
  for (const path of doc.buffers.keys()) if (absolute(root, path) === file) return path;
  return file.slice(root.length + 1);
}

type Task = {
  doc: Doc;
  call: { kind: keyof Calls };
  signal: AbortSignal;
  done: (result: unknown) => void;
};
let session: Promise<Worker> | undefined;
let sequence = 0;
let running: Task | undefined;
let finish: ((reply: Reply) => void) | undefined;
const queue: Task[] = [];
// The text the worker holds of each open file, by workspace root.
const sent = new Map<string, Map<string, string>>();
let seen = filesEpoch();
let idle: number | undefined;

function stop() {
  void session?.then(
    (worker) => worker.terminate(),
    () => {},
  );
  session = undefined;
  finish?.({ id: -1 });
  for (const task of queue.splice(0)) task.done(undefined);
  sent.clear();
  window.clearTimeout(idle);
}

async function start() {
  const response = await fetch(new URL(asset, import.meta.url), {
    mode: "same-origin",
    redirect: "error",
  });
  if (!response.ok || !response.body) throw Error("Language asset unavailable");
  const bytes = await new Response(
    response.body.pipeThrough(new DecompressionStream("gzip")),
  ).arrayBuffer();
  const url = URL.createObjectURL(new Blob([bytes], { type: "text/javascript" }));
  try {
    const worker = new Worker(url, { name: "W Code TypeScript" });
    worker.onmessage = ({ data }: MessageEvent<Reply>) => finish?.(data);
    worker.onerror = stop;
    return worker;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// The open buffers of a workspace lie over its files on disk. Cap them and send changed text only.
function changes(root: string, doc: Doc, source: string) {
  const path = absolute(root, doc.path);
  const open = new Map([[path, source]]);
  let remaining = 2_000_000 - source.length;
  for (const [name, buffer] of doc.buffers) {
    const text = buffer.text;
    if (name === doc.path || !script.test(name) || text.length > 200_000 || text.length > remaining)
      continue;
    if (open.size >= 64) break;
    remaining -= text.length;
    open.set(absolute(root, name), text);
  }
  let known = sent.get(root);
  if (!known) sent.set(root, (known = new Map()));
  const changed: Request["changes"] = [];
  for (const name of known.keys())
    if (!open.has(name)) {
      known.delete(name);
      changed.push([name, null]);
    }
  for (const [name, text] of open)
    if (known.get(name) !== text) {
      known.set(name, text);
      changed.push([name, text]);
    }
  return changed;
}

// One request at a time. A request that was given up while it waited never reaches the worker,
// so typing ahead of a slow first check does not queue work nobody reads.
async function pump() {
  if (running) return;
  const task = queue.shift();
  if (!task) return;
  if (task.signal.aborted) {
    task.done(undefined);
    return pump();
  }
  running = task;
  const current = (session ??= start());
  let result: unknown;
  try {
    const worker = await current;
    const { doc } = task;
    const source = doc.buffers.get(doc.path);
    if (!task.signal.aborted && current === session && source) {
      const root = rootOf(doc.workspace);
      const request = {
        ...task.call,
        id: ++sequence,
        path: absolute(root, doc.path),
        workspace: {
          root,
          hostRoot: doc.workspace,
          caseSensitive: !/^[a-z]:|\\/i.test(doc.workspace) && !navigator.platform.startsWith("Mac"),
          files: doc.workspace ? projectFiles() : undefined,
        },
        changes: changes(root, doc, source.text),
        format: {
          tabSize: source.indentation.tabSize,
          spaces: source.indentation.unit !== "\t",
        },
        refresh: seen !== filesEpoch(),
      } as Request;
      seen = filesEpoch();
      const reply = new Promise<Reply>((resolve) => (finish = resolve));
      worker.postMessage(request);
      // The first answer in a large project reads thousands of files.
      const deadline = window.setTimeout(() => {
        if (current === session) stop();
      }, 120_000);
      const { id, result: value } = await reply;
      window.clearTimeout(deadline);
      if (id === request.id) result = value;
    }
  } catch {
    if (current === session) stop();
  }
  finish = undefined;
  running = undefined;
  task.done(task.signal.aborted ? undefined : result);
  void pump();
}

function ask<K extends keyof Calls>(
  kind: K,
  doc: Doc,
  call: Calls[K]["call"],
  signal: AbortSignal,
): Promise<Calls[K]["result"] | undefined> {
  if (signal.aborted || typeof Worker === "undefined" || typeof DecompressionStream === "undefined")
    return Promise.resolve(undefined);
  window.clearTimeout(idle);
  // A restart builds the project's program again, so keep an unused worker for a while.
  idle = window.setTimeout(stop, 10 * 60_000);
  return new Promise((resolve) => {
    queue.push({
      doc,
      call: { ...call, kind },
      signal,
      done: resolve as (result: unknown) => void,
    });
    void pump();
  });
}

const service: LanguageService = {
  completionTriggers: ".\"'`/@<#",
  signatureTriggers: "(,<",
  closeTagTriggers: ">",
  check: (doc, signal) => ask("check", doc, {}, signal),
  complete: (doc, position, trigger, signal) => ask("complete", doc, { position, trigger }, signal),
  resolve: (doc, position, item, signal) =>
    ask("resolve", doc, { position, data: item.data }, signal),
  hover: (doc, position, signal) => ask("hover", doc, { position }, signal),
  signature: (doc, position, trigger, signal) =>
    ask("signature", doc, { position, trigger }, signal),
  async definition(doc, position, signal) {
    const targets = await ask("definition", doc, { position }, signal);
    return targets?.map((target) => ({ ...target, path: target.path && local(doc, target.path) }));
  },
  highlights: (doc, position, signal) => ask("highlights", doc, { position }, signal),
  format: (doc, _options, signal) => ask("format", doc, {}, signal),
  fixes: (doc, range, signal) => ask("fixes", doc, range, signal),
  renameAt: (doc, position, signal) => ask("renameAt", doc, { position }, signal),
  async rename(doc, position, name, signal) {
    const files = await ask("rename", doc, { position, name }, signal);
    return files?.map((file) => ({ ...file, path: local(doc, file.path) }));
  },
  closeTag: (doc, position, signal) =>
    /x$/i.test(doc.path)
      ? ask("closeTag", doc, { position }, signal)
      : Promise.resolve(undefined),
};
registerService(["typescript", "typescriptreact", "javascript", "javascriptreact"], service);
