import { packLanguageWorker } from "./pack" with { type: "macro" };
import asset from "../generated/typescript-worker.gz" with { type: "file" };
import type { Doc, LanguageService } from "../protocol";
import { filesEpoch, projectFiles, registerService } from "../services";
import { languageClient, loadWorker, workers } from "../worker";
import type { Calls, Request } from "./messages";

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

// The text the worker holds of each open file, by workspace root, the root used last at the end.
const sent = new Map<string, Map<string, string>>();
let seen = filesEpoch();
const client = languageClient(loadWorker(asset, "W Code TypeScript"), {
  serial: true,
  // The first answer in a large project reads thousands of files.
  timeout: 120_000,
  // Rebuilding a project is expensive. Keep an unused compiler for a while.
  idle: 10 * 60_000,
  reset: () => sent.clear(),
});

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
  const known = sent.get(root) ?? new Map<string, string>();
  sent.delete(root);
  sent.set(root, known);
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

function ask<K extends keyof Calls>(
  kind: K,
  doc: Doc,
  call: Calls[K]["call"],
  signal: AbortSignal,
): Promise<Calls[K]["result"] | undefined> {
  if (signal.aborted || !workers()) return Promise.resolve(undefined);
  // Positions are relative to the version the caller saw, even when the compiler is busy.
  const text = doc.buffers.get(doc.path)?.text;
  return client.ask<Calls[K]["result"]>((id) => {
    const source = doc.buffers.get(doc.path);
    if (!source || text === undefined) return;
    const root = rootOf(doc.workspace);
    const changed = changes(root, doc, text);
    // The worker keeps the programs of the three workspaces used last.
    const forget = [...sent.keys()].slice(0, -3);
    for (const old of forget) sent.delete(old);
    const request = {
      ...call,
      kind,
      id,
      path: absolute(root, doc.path),
      workspace: {
        root,
        hostRoot: doc.workspace,
        caseSensitive: !/^[a-z]:|\\/i.test(doc.workspace) && !navigator.platform.startsWith("Mac"),
        files: doc.workspace ? projectFiles() : undefined,
      },
      changes: changed,
      forget,
      format: {
        tabSize: source.indentation.tabSize,
        spaces: source.indentation.unit !== "\t",
      },
      refresh: seen !== filesEpoch(),
    } as Request;
    seen = filesEpoch();
    return request;
  }, signal);
}

const service: LanguageService = {
  completionTriggers: ".\"'`/@<#",
  signatureTriggers: "(,<",
  closeTagTriggers: ">",
  check: (doc, signal) => ask("check", doc, {}, signal),
  complete: (doc, position, trigger, signal) => ask("complete", doc, { position, trigger }, signal),
  resolve: (doc, position, item, signal) => ask("resolve", doc, { position, data: item.data }, signal),
  hover: (doc, position, signal) => ask("hover", doc, { position }, signal),
  signature: (doc, position, trigger, signal) => ask("signature", doc, { position, trigger }, signal),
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
    /x$/i.test(doc.path) ? ask("closeTag", doc, { position }, signal) : Promise.resolve(undefined),
};
registerService(["typescript", "typescriptreact", "javascript", "javascriptreact"], service);
