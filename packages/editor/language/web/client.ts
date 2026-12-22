import { packWebWorker } from "./pack" with { type: "macro" };
import asset from "../generated/web-worker.gz" with { type: "file" };
import type { CompletionDetail, Doc, LanguageService } from "../protocol";
import { registerService } from "../services";
import { startWorker, workers } from "../worker";
import type { Calls, Reply, Request, WebLanguage } from "./messages";

packWebWorker();

let session: Promise<Worker> | undefined;
let sequence = 0;
const waiting = new Map<number, (result: unknown) => void>();

function stop() {
  void session?.then(
    (worker) => worker.terminate(),
    () => {},
  );
  session = undefined;
  for (const done of waiting.values()) done(undefined);
  waiting.clear();
}
async function start() {
  const worker = await startWorker(asset, "W Code Web Languages");
  worker.onmessage = ({ data }: MessageEvent<Reply>) => {
    waiting.get(data.id)?.(data.result);
    waiting.delete(data.id);
  };
  worker.onerror = stop;
  return worker;
}

async function ask<K extends keyof Calls>(
  language: WebLanguage,
  kind: K,
  doc: Doc,
  call: Calls[K]["call"],
  signal: AbortSignal,
): Promise<Calls[K]["result"] | undefined> {
  const source = doc.buffers.get(doc.path);
  if (signal.aborted || !source || !workers()) return;
  // The text the request was made for. Its positions mean nothing in a later one.
  const text = source.text;
  const { tabSize, unit } = source.indentation;
  const current = (session ??= start());
  try {
    const worker = await current;
    if (signal.aborted || current !== session) return;
    const id = ++sequence;
    const reply = new Promise<unknown>((resolve) => waiting.set(id, resolve));
    worker.postMessage({
      ...call,
      kind,
      id,
      language,
      name: doc.path.slice(doc.path.lastIndexOf("/") + 1),
      text,
      format: { tabSize, spaces: unit !== "\t" },
    } as Request);
    const result = await reply;
    return signal.aborted ? undefined : (result as Calls[K]["result"] | undefined);
  } catch {
    if (current === session) stop();
  }
}

const service = (language: WebLanguage, triggers: string): LanguageService => ({
  completionTriggers: triggers,
  closeTagTriggers: language === "html" ? ">" : undefined,
  check: (doc, signal) => ask(language, "check", doc, {}, signal),
  complete: (doc, position, _trigger, signal) => ask(language, "complete", doc, { position }, signal),
  // The worker sends what it knows of an item along with it.
  resolve: async (_doc, _position, item) => item.data as CompletionDetail,
  hover: (doc, position, signal) => ask(language, "hover", doc, { position }, signal),
  highlights:
    language === "html" || language === "css"
      ? (doc, position, signal) => ask(language, "highlights", doc, { position }, signal)
      : undefined,
  format: (doc, _options, signal) => ask(language, "format", doc, {}, signal),
  closeTag:
    language === "html"
      ? (doc, position, signal) => ask(language, "closeTag", doc, { position }, signal)
      : undefined,
});
registerService(["html"], service("html", '</"=:-@!'));
registerService(["css"], service("css", "-:/@!"));
registerService(["json"], service("json", '":'));
registerService(["jsonc"], service("jsonc", '":'));
