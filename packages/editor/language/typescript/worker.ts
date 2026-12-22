import type TS from "typescript";
import type { CompletionKind, FileEdits, Fix, Problem, TextEdit } from "../protocol";
import { fuzzy } from "../fuzzy";
import type { Calls, Reply, Request } from "./messages";
import { Workspace } from "./project";

// The service reads text only. It runs no code of the project, and loads no compiler plugin.
declare const ts: typeof TS;

const kinds: Record<string, CompletionKind> = {
  keyword: "keyword",
  "primitive type": "keyword",
  script: "file",
  directory: "folder",
  module: "module",
  "external module name": "module",
  class: "class",
  "local class": "class",
  interface: "interface",
  type: "type",
  "type parameter": "type",
  enum: "enum",
  "enum member": "enumMember",
  var: "variable",
  "local var": "variable",
  let: "variable",
  using: "variable",
  "await using": "variable",
  parameter: "variable",
  alias: "variable",
  const: "constant",
  function: "function",
  "local function": "function",
  call: "function",
  method: "method",
  constructor: "constructor" as const,
  construct: "constructor",
  property: "property",
  getter: "property",
  setter: "property",
  accessor: "property",
  index: "property",
  "JSX attribute": "attribute",
  string: "value",
};
const preferences: TS.UserPreferences = {
  includeCompletionsForModuleExports: true,
  includeCompletionsForImportStatements: true,
  includeCompletionsWithInsertText: true,
  includeAutomaticOptionalChainCompletions: true,
  includePackageJsonAutoImports: "auto",
  allowIncompleteCompletions: true,
  jsxAttributeCompletionStyle: "none",
  providePrefixAndSuffixTextForRename: true,
  displayPartsForJSDoc: true,
};
const text = (parts?: TS.SymbolDisplayPart[]) => ts.displayPartsToString(parts);
const edit = ({ span, newText }: TS.TextChange): TextEdit => ({
  start: span.start,
  end: span.start + span.length,
  text: newText,
});
function documentation(parts?: TS.SymbolDisplayPart[], tags?: TS.JSDocTagInfo[]) {
  const blocks = [text(parts)];
  for (const tag of tags ?? []) {
    const body = text(tag.text);
    const [, name, rest] = /^(\S+)\s*([\s\S]*)$/.exec(body) ?? [];
    if (tag.name === "param" && name) blocks.push("@param `" + name + "`" + (rest && " — " + rest));
    else if (tag.name === "example" && !body.includes("```"))
      blocks.push("@example\n```\n" + body + "\n```");
    else blocks.push("@" + tag.name + (body && " — " + body));
  }
  return blocks.filter(Boolean).join("\n\n").slice(0, 8000) || undefined;
}

const workspaces = new Map<string, Workspace>();
// The client decides which workspaces to keep, as it has to send their open files again.
function workspaceOf({ root, hostRoot, caseSensitive, files }: Request["workspace"]) {
  let workspace = workspaces.get(root);
  if (!workspace)
    workspaces.set(root, (workspace = new Workspace(root, hostRoot, files, caseSensitive)));
  return workspace;
}

type Handlers = {
  [K in keyof Calls]: (context: {
    request: Request & { kind: K };
    workspace: Workspace;
    service: TS.LanguageService;
    path: string;
    source: string;
    format: TS.FormatCodeSettings;
  }) => Calls[K]["result"] | undefined;
};
const handlers: Handlers = {
  check({ workspace, service, path, source }) {
    const problems: Problem[] = [];
    // Without the workspace's files an import of an unopened file says nothing about the code.
    const unknown = workspace.disk.online ? [] : [2307, 2792, 2688, 6053, 7016];
    for (const d of [
      ...service.getSyntacticDiagnostics(path),
      ...service.getSemanticDiagnostics(path),
      ...service.getSuggestionDiagnostics(path),
    ]) {
      if (d.start === undefined || unknown.includes(d.code)) continue;
      const hint = d.category === ts.DiagnosticCategory.Suggestion;
      // Of the suggestions only unused and deprecated code has a look of its own.
      if (hint && !d.reportsUnnecessary && !d.reportsDeprecated) continue;
      const start = Math.min(d.start, Math.max(0, source.length - 1));
      problems.push({
        start,
        end: Math.min(source.length, start + Math.max(1, d.length ?? 0)),
        code: "ts(" + d.code + ")",
        message: ts.flattenDiagnosticMessageText(d.messageText, "\n").slice(0, 1500),
        severity: hint ? "hint" : d.category === ts.DiagnosticCategory.Warning ? "warning" : "error",
        ...(d.reportsUnnecessary ? { unused: true } : {}),
        ...(d.reportsDeprecated ? { deprecated: true } : {}),
      });
      if (problems.length === 200) break;
    }
    return problems.sort((a, b) => a.start - b.start);
  },
  complete({ request, service, path, source }) {
    const { position, trigger } = request;
    const info = service.getCompletionsAtPosition(path, position, {
      ...preferences,
      triggerCharacter: trigger as TS.CompletionsTriggerCharacter | undefined,
      triggerKind: trigger
        ? ts.CompletionTriggerKind.TriggerCharacter
        : ts.CompletionTriggerKind.Invoked,
    });
    if (!info) return;
    const word = source.slice(0, position).match(/[\w$]*$/)![0];
    const from = position - word.length;
    const commit = info.isNewIdentifierLocation ? undefined : ".,;(";
    const matched = [];
    for (const entry of info.entries) {
      // A private name begins with a character that no word holds.
      const sharp = entry.name[0] === "#" && source[from - 1] === "#";
      const span =
        entry.replacementSpan ?? (sharp ? { start: from - 1, length: word.length + 1 } : undefined);
      const typed = span && span.start <= position ? source.slice(span.start, position) : word;
      let filter = entry.filterText ?? entry.name;
      let match = fuzzy(typed, filter);
      // An insertion like `?.name` also replaces the dot before the word.
      if (!match && span && span.start < from) {
        filter = source.slice(span.start, from) + filter;
        match = fuzzy(typed, filter);
      }
      if (match) matched.push({ entry, span, filter, score: match.score });
    }
    matched.sort(
      (a, b) =>
        b.score - a.score ||
        a.entry.sortText.localeCompare(b.entry.sortText) ||
        a.entry.name.localeCompare(b.entry.name),
    );
    return {
      incomplete: matched.length > 300 || !!info.isIncomplete,
      items: matched.slice(0, 300).map(({ entry, span, filter }) => {
        const optional = entry.kindModifiers?.split(",").includes("optional");
        const label = entry.name + (optional ? "?" : "");
        return {
          label,
          kind: kinds[entry.kind] ?? "word",
          detail: text(entry.sourceDisplay) || entry.labelDetails?.description,
          sort: entry.sortText,
          filter: filter === label ? undefined : filter,
          insert: entry.insertText ?? (optional ? entry.name : undefined),
          range: span && { start: span.start, end: span.start + span.length },
          commit,
          deprecated: entry.kindModifiers?.split(",").includes("deprecated") || undefined,
          data: { name: entry.name, source: entry.source, data: entry.data },
        };
      }),
    };
  },
  resolve({ request, service, path, format }) {
    const item = request.data as {
      name: string;
      source?: string;
      data?: TS.CompletionEntryData;
    };
    const details = service.getCompletionEntryDetails(
      path,
      request.position,
      item.name,
      format,
      item.source,
      preferences,
      item.data,
    );
    if (!details) return;
    return {
      signature: text(details.displayParts) || undefined,
      documentation: documentation(details.documentation, details.tags),
      // An import that an item needs lands in this file.
      edits: details.codeActions
        ?.flatMap((action) => action.changes)
        .filter((change) => change.fileName === path)
        .flatMap((change) => change.textChanges.map(edit)),
    };
  },
  hover({ request, service, path }) {
    const info = service.getQuickInfoAtPosition(path, request.position);
    if (!info) return;
    return {
      start: info.textSpan.start,
      end: info.textSpan.start + info.textSpan.length,
      signature: text(info.displayParts) || undefined,
      documentation: documentation(info.documentation, info.tags),
    };
  },
  signature({ request, service, path }) {
    const { trigger } = request;
    const help = service.getSignatureHelpItems(path, request.position, {
      triggerReason:
        trigger === "(" || trigger === "," || trigger === "<"
          ? { kind: "characterTyped", triggerCharacter: trigger }
          : { kind: "invoked" },
    });
    if (!help) return;
    return {
      active: help.selectedItemIndex,
      parameter: help.argumentIndex,
      signatures: help.items.map((item) => {
        let label = text(item.prefixDisplayParts);
        const parameters = item.parameters.map((parameter, i) => {
          if (i) label += text(item.separatorDisplayParts);
          const start = label.length;
          label += text(parameter.displayParts);
          return {
            start,
            end: label.length,
            documentation: text(parameter.documentation) || undefined,
          };
        });
        label += text(item.suffixDisplayParts);
        return {
          label,
          parameters,
          documentation: documentation(
            item.documentation,
            item.tags.filter((tag) => tag.name !== "param"),
          ),
        };
      }),
    };
  },
  definition({ request, workspace, service, path }) {
    const found = service.getDefinitionAndBoundSpan(path, request.position);
    return found?.definitions?.map(({ fileName, textSpan }) => {
      const file = service.getProgram()?.getSourceFile(fileName);
      const at = file ? ts.getLineAndCharacterOfPosition(file, textSpan.start) : undefined;
      return {
        path: workspace.relative(fileName) === undefined ? null : fileName,
        line: (at?.line ?? 0) + 1,
        column: (at?.character ?? 0) + 1,
        length: textSpan.length,
      };
    });
  },
  highlights({ request, service, path }) {
    const spans =
      service.getDocumentHighlights(path, request.position, [path])?.[0]?.highlightSpans ?? [];
    return spans.map(({ textSpan, kind }) => ({
      start: textSpan.start,
      end: textSpan.start + textSpan.length,
      write: kind === ts.HighlightSpanKind.writtenReference,
    }));
  },
  format: ({ service, path, format }) => service.getFormattingEditsForDocument(path, format).map(edit),
  fixes({ request, service, path, format }) {
    const { start, end } = request;
    const codes = new Set<number>();
    for (const d of [
      ...service.getSyntacticDiagnostics(path),
      ...service.getSemanticDiagnostics(path),
      ...service.getSuggestionDiagnostics(path),
    ])
      if (d.start !== undefined && d.start <= end && d.start + (d.length ?? 0) >= start)
        codes.add(d.code);
    const fixes = new Map<string, Fix>();
    for (const fix of codes.size
      ? service.getCodeFixesAtPosition(path, start, end, [...codes], format, preferences)
      : [])
      // A fix that also edits another file would be half applied.
      if (fix.changes.length && fix.changes.every((change) => change.fileName === path))
        fixes.set(fix.description, {
          title: fix.description,
          edits: fix.changes.flatMap((change) => change.textChanges.map(edit)),
        });
    return [...fixes.values()];
  },
  renameAt({ request, service, path, source }) {
    const info = service.getRenameInfo(path, request.position, preferences);
    if (!info.canRename) return;
    const { start, length } = info.triggerSpan;
    return { start, end: start + length, name: source.slice(start, start + length) };
  },
  rename({ request, workspace, service, path }) {
    const locations = service.findRenameLocations(path, request.position, false, false, preferences);
    if (!locations?.length) return;
    const files = new Map<string, FileEdits>();
    for (const { fileName, textSpan, prefixText = "", suffixText = "" } of locations) {
      const content = workspace.text(fileName);
      // A name declared outside the workspace cannot be renamed from here.
      if (workspace.relative(fileName) === undefined || content === undefined) return;
      let file = files.get(fileName);
      if (!file) files.set(fileName, (file = { path: fileName, edits: [] }));
      const end = textSpan.start + textSpan.length;
      // A file read from disk may write a line break as two characters. The editor counts one.
      const start = textSpan.start - (content.slice(0, textSpan.start).split("\r\n").length - 1);
      file.edits.push({
        start,
        end: start + textSpan.length,
        text: prefixText + request.name + suffixText,
        expect: content.slice(textSpan.start, end),
      });
    }
    return [...files.values()];
  },
  closeTag: ({ request, service, path }) =>
    service.getJsxClosingTagAtPosition(path, request.position)?.newText,
};

export function answer(request: Request): Reply {
  for (const root of request.forget ?? []) {
    workspaces.get(root)?.dispose();
    workspaces.delete(root);
  }
  const workspace = workspaceOf(request.workspace);
  workspace.update(request.changes);
  const { id, path, kind } = request;
  const source = workspace.text(path);
  if (source === undefined) return { id };
  const { tabSize, spaces } = request.format;
  const handle = handlers[kind] as (context: object) => unknown;
  return {
    id,
    result: handle({
      request,
      workspace,
      path,
      source,
      service: workspace.service(path, request.refresh),
      format: {
        ...ts.getDefaultFormatCodeSettings("\n"),
        tabSize,
        indentSize: tabSize,
        convertTabsToSpaces: spaces,
        semicolons: ts.SemicolonPreference.Ignore,
      },
    }),
  };
}
self.onmessage = (event: MessageEvent<Request>) => {
  try {
    self.postMessage(answer(event.data));
  } catch {
    self.postMessage({ id: event.data.id });
  }
};
