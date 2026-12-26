import { packWebWorker } from "./pack" with { type: "macro" };
import asset from "../generated/web-worker.gz" with { type: "file" };
import type { CompletionDetail, Doc, LanguageService } from "../protocol";
import { registerService } from "../services";
import { languageClient, loadWorker, workers } from "../worker";
import type { Calls, Request, WebLanguage } from "./messages";

packWebWorker();

const client = languageClient(loadWorker(asset, "W Code Web Languages"));

function ask<K extends keyof Calls>(
  language: WebLanguage,
  kind: K,
  doc: Doc,
  call: Calls[K]["call"],
  signal: AbortSignal,
): Promise<Calls[K]["result"] | undefined> {
  const source = doc.buffers.get(doc.path);
  if (signal.aborted || !source || !workers()) return Promise.resolve(undefined);
  // The text the request was made for. Its positions mean nothing in a later one.
  const text = source.text;
  const { tabSize, unit } = source.indentation;
  return client.ask<Calls[K]["result"]>(
    (id) =>
      ({
        ...call,
        kind,
        id,
        language,
        name: doc.path.slice(doc.path.lastIndexOf("/") + 1),
        text,
        format: { tabSize, spaces: unit !== "\t" },
      }) as Request,
    signal,
  );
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
