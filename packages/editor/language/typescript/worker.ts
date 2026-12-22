import type { LanguageServiceHost, CompilerOptions, IScriptSnapshot } from "typescript";
import type { Request, Reply, Problem } from "./protocol";

// pack.ts supplies the browser compiler and official declarations. The worker host
// reads snapshots only. No tsconfig, plugins, file system, emit or module execution.
declare const ts: typeof import("typescript");
declare const standardLibraries: Record<string, string>;
const files = new Map<string, { snapshot: IScriptSnapshot; version: number; text: string }>();
const roots = new Set<string>();
let revision = 0;
function put(path: string, text: string) {
  files.set(path, { snapshot: ts.ScriptSnapshot.fromString(text), version: ++revision, text });
}
for (const [file, text] of Object.entries(standardLibraries)) put("/lib/" + file, text);

const options: CompilerOptions = {
  target: ts.ScriptTarget.ES2024,
  module: ts.ModuleKind.ESNext,
  moduleResolution: ts.ModuleResolutionKind.Bundler,
  moduleDetection: ts.ModuleDetectionKind.Force,
  allowJs: true,
  checkJs: true,
  strictNullChecks: true,
  jsx: ts.JsxEmit.Preserve,
  allowImportingTsExtensions: true,
  skipLibCheck: true,
  noEmit: true,
  types: [],
};
const host: LanguageServiceHost = {
  getCurrentDirectory: () => "/workspace",
  getCompilationSettings: () => options,
  getDefaultLibFileName: () => "/lib/lib.es2024.full.d.ts",
  getScriptFileNames: () => [...roots],
  getScriptSnapshot: (file) => files.get(file)?.snapshot,
  getScriptVersion: (file) => String(files.get(file)?.version ?? 0),
  getProjectVersion: () => String(revision),
  readFile: (file) => files.get(file)?.text,
  fileExists: (file) => files.has(file),
  useCaseSensitiveFileNames: () => true,
};
const service = ts.createLanguageService(host);

function answer({ id, kind, path, position, changes }: Request): Reply {
  let membership = false;
  for (const [name, text] of changes) {
    if (text === null) {
      roots.delete(name);
      files.delete(name);
      revision++;
      membership = true;
    } else {
      if (!roots.has(name)) membership = true;
      roots.add(name);
      put(name, text);
    }
  }
  // An import that was unresolved can become resolvable when a tab opens.
  if (membership) service.cleanupSemanticCache();
  const text = files.get(path)?.text;
  if (text === undefined) return { id };
  if (kind === "complete") {
    const completions = service.getCompletionsAtPosition(path, position, {
      includeCompletionsForModuleExports: false,
    });
    const prefix = text
      .slice(0, position)
      .match(/[\w$]*$/)![0]
      .toLowerCase();
    const items = completions?.entries
      .filter((e) => e.name.toLowerCase().startsWith(prefix) && !e.hasAction)
      .sort((a, b) => a.sortText.localeCompare(b.sortText) || a.name.localeCompare(b.name))
      .slice(0, 150)
      .map((e) => e.name);
    return { id, items };
  }
  if (kind === "highlight") {
    const spans = service.getDocumentHighlights(path, position, [path])?.[0]?.highlightSpans ?? [];
    return {
      id,
      highlights: spans.map(({ textSpan, kind }) => ({
        start: textSpan.start,
        end: textSpan.start + textSpan.length,
        write: kind === ts.HighlightSpanKind.writtenReference,
      })),
    };
  }
  if (kind === "hover") {
    const info = service.getQuickInfoAtPosition(path, position);
    if (!info) return { id };
    return {
      id,
      info: [ts.displayPartsToString(info.displayParts), ts.displayPartsToString(info.documentation)]
        .filter(Boolean)
        .join("\n\n")
        .slice(0, 3000),
    };
  }
  const problems: Problem[] = [];
  for (const d of [...service.getSyntacticDiagnostics(path), ...service.getSemanticDiagnostics(path)]) {
    // Dependencies outside the open set aren't evidence of broken project imports.
    if (d.start === undefined || [2307, 2792, 2688, 6053, 7016].includes(d.code)) continue;
    const start = Math.min(d.start, Math.max(0, text.length - 1));
    problems.push({
      start,
      end: Math.min(text.length, start + Math.max(1, d.length ?? 0)),
      code: d.code,
      message: ts.flattenDiagnosticMessageText(d.messageText, "\n").slice(0, 1500),
    });
    if (problems.length === 100) break;
  }
  return { id, problems: problems.sort((a, b) => a.start - b.start) };
}
self.onmessage = (event: MessageEvent<Request>) => {
  try {
    self.postMessage(answer(event.data));
  } catch {
    self.postMessage({ id: event.data.id });
  }
};
