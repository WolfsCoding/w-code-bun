import { packLanguageWorker } from "./pack" with { type: "macro" };
import asset from "./generated/typescript-worker.gz" with { type: "file" };
import type { Query, Reply, Request } from "./protocol";
import type { TextBuffer } from "../model";

packLanguageWorker();

export function supported(path: string, text: string) {
  return /\.[cm]?[jt]sx?$/i.test(path) && text.length <= 200_000;
}
function virtual(path: string) {
  return "/workspace/" + path.replaceAll("\\", "/").replace(/^\/+/, "");
}
let session: Promise<Worker> | undefined;
let sequence = 0;
const waiting = new Map<number, (reply: Reply) => void>();
const sent = new Map<string, string>();
let idle: number | undefined;

function stop() {
  void session?.then(
    (worker) => worker.terminate(),
    () => {},
  );
  session = undefined;
  for (const [id, resolve] of waiting) resolve({ id });
  waiting.clear();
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
    worker.onmessage = ({ data }: MessageEvent<Reply>) => {
      waiting.get(data.id)?.(data);
      waiting.delete(data.id);
    };
    worker.onerror = stop;
    return worker;
  } finally {
    URL.revokeObjectURL(url);
  }
}

// Share one incremental project across editor groups. Cap the project and send
// changed text only. Pending replies become no-ops after an editor changes intent.
export async function query(request: Query, buffers: Map<string, TextBuffer>, signal: AbortSignal) {
  if (signal.aborted || typeof Worker === "undefined" || typeof DecompressionStream === "undefined")
    return;
  window.clearTimeout(idle);
  idle = window.setTimeout(stop, 60_000);
  const current = (session ??= start());
  try {
    const worker = await current;
    if (signal.aborted || current !== session) return;
    const source = buffers.get(request.path);
    if (!source || !supported(request.path, source.text)) return;
    const path = virtual(request.path);
    const project = new Map([[path, source.text]]);
    let remaining = 2_000_000 - source.text.length;
    for (const [name, buffer] of buffers) {
      if (name === request.path || !supported(name, buffer.text) || buffer.text.length > remaining)
        continue;
      if (project.size >= 64) break;
      remaining -= buffer.text.length;
      project.set(virtual(name), buffer.text);
    }
    const changes: Request["changes"] = [];
    for (const name of sent.keys())
      if (!project.has(name)) {
        sent.delete(name);
        changes.push([name, null]);
      }
    for (const [name, text] of project)
      if (sent.get(name) !== text) {
        sent.set(name, text);
        changes.push([name, text]);
      }
    const id = ++sequence;
    const task: Request = { ...request, id, path, changes };
    const reply = new Promise<Reply>((resolve) => waiting.set(id, resolve));
    worker.postMessage(task);
    const deadline = window.setTimeout(() => {
      if (current === session) stop();
    }, 10000);
    const result = await reply;
    window.clearTimeout(deadline);
    if (!signal.aborted) return result;
  } catch {
    if (current === session) stop();
  }
}
