import { getCSSLanguageService } from "vscode-css-languageservice";
// The CSS service is built on older types that these take in as well.
import {
  getLanguageService as getHTMLLanguageService,
  InsertTextFormat,
  TextDocument,
  TokenType,
  type CompletionItem,
  type CompletionList,
  type Diagnostic,
  type DocumentHighlight,
  type Hover,
  type MarkupKind,
  type Position,
  type Range,
  type TextEdit,
} from "vscode-html-languageservice";
import { getLanguageService as getJSONLanguageService } from "vscode-json-languageservice";
import type { Completion, CompletionDetail, CompletionKind, FormatOptions } from "../protocol";
import type { Reply, Request, WebLanguage } from "./messages";
import packageSchema from "./schemas/package-schema.json";
import tsconfigSchema from "./schemas/tsconfig-schema.json";

// As Markdown the documentation comes with escapes, entities and inline images.
const formats: MarkupKind[] = ["plaintext"];
const clientCapabilities = {
  textDocument: {
    completion: { completionItem: { documentationFormat: formats } },
    hover: { contentFormat: formats },
  },
};
const css = getCSSLanguageService({ clientCapabilities });
const html = getHTMLLanguageService({ clientCapabilities });
const packed: Partial<Record<string, object>> = {
  package: packageSchema,
  tsconfig: tsconfigSchema,
  // TypeScript reads both files the same way.
  jsconfig: tsconfigSchema,
};
const json = getJSONLanguageService({
  clientCapabilities,
  // Nothing is fetched. A schema that is not packed, named by a file or by another schema, allows
  // anything.
  schemaRequestService: async (uri) => {
    const name = /^https?:\/\/(?:json|www)\.schemastore\.org\/(package|[jt]sconfig)(?:\.json)?$/.exec(
      uri,
    )?.[1];
    return JSON.stringify((name && packed[name]) || {});
  },
});
json.configure({
  schemas: [
    { uri: "https://www.schemastore.org/package.json", fileMatch: ["package.json"] },
    {
      uri: "https://www.schemastore.org/tsconfig.json",
      fileMatch: ["tsconfig.json", "tsconfig.*.json", "jsconfig.json", "jsconfig.*.json"],
    },
  ],
});

type Maybe<T> = T | null | PromiseLike<T | null>;
type Mode = {
  name: string;
  kinds?: Partial<Record<number, CompletionKind>>;
  check?(doc: TextDocument): Diagnostic[] | PromiseLike<Diagnostic[]>;
  complete(doc: TextDocument, at: Position): Maybe<CompletionList>;
  hover(doc: TextDocument, at: Position): Maybe<Hover>;
  highlights?(doc: TextDocument, at: Position): DocumentHighlight[];
  format(doc: TextDocument, options: { tabSize: number; insertSpaces: boolean }): TextEdit[];
  closeTag?(doc: TextDocument, at: Position): string | null;
};

const styles: Mode = {
  name: "css",
  check: (doc) => css.doValidation(doc, css.parseStylesheet(doc)),
  complete: (doc, at) => css.doComplete(doc, at, css.parseStylesheet(doc)),
  hover: (doc, at) => css.doHover(doc, at, css.parseStylesheet(doc)),
  highlights: (doc, at) => css.findDocumentHighlights(doc, at, css.parseStylesheet(doc)),
  format: (doc, options) =>
    css.format(doc, undefined, { ...options, insertFinalNewline: doc.getText().endsWith("\n") }),
};
const markup: Mode = {
  name: "html",
  // The service files tags, attributes and their values under these kinds.
  kinds: { 10: "tag", 12: "attribute", 11: "value" },
  complete: (doc, at) => html.doComplete(doc, at, html.parseHTMLDocument(doc)),
  hover: (doc, at) => html.doHover(doc, at, html.parseHTMLDocument(doc)),
  highlights: (doc, at) => html.findDocumentHighlights(doc, at, html.parseHTMLDocument(doc)),
  format: (doc, options) =>
    html.format(doc, undefined, { ...options, endWithNewline: doc.getText().endsWith("\n") }),
  closeTag: (doc, at) => html.doTagComplete(doc, at, html.parseHTMLDocument(doc)),
};
const data = (comments: "ignore" | "error"): Mode => ({
  name: "json",
  check: (doc) =>
    json.doValidation(doc, json.parseJSONDocument(doc), { comments, trailingCommas: comments }),
  complete: (doc, at) => json.doComplete(doc, at, json.parseJSONDocument(doc)),
  hover: async (doc, at) => {
    const hover = await json.doHover(doc, at, json.parseJSONDocument(doc));
    // The service escapes a schema's plain descriptions as Markdown.
    return (
      hover && {
        ...hover,
        contents: words(hover.contents)
          .replace(/\\(\n|[^\w\s])/g, "$1")
          .replaceAll("&nbsp;", " "),
      }
    );
  },
  format: (doc, options) => json.format(doc, undefined, options),
});
const modes: Record<WebLanguage, Mode> = {
  html: markup,
  css: styles,
  json: data("error"),
  jsonc: data("ignore"),
};

const kinds: Partial<Record<number, CompletionKind>> = {
  2: "method",
  3: "function",
  4: "constructor",
  5: "field",
  6: "variable",
  7: "class",
  8: "interface",
  9: "module",
  10: "property",
  11: "unit",
  12: "value",
  13: "enum",
  14: "keyword",
  15: "snippet",
  16: "color",
  17: "file",
  19: "folder",
  20: "enumMember",
  21: "constant",
};

/**
 * The style sheets of a page. Each stands alone, as in a browser, so a mistake in one stays in
 * it. What comes before a sheet is blanked so offsets stay, and nothing comes after it.
 */
function sheets(text: string) {
  const scanner = html.createScanner(text);
  const blank = (part: string) => part.replace(/[^\n]/g, " ");
  const found: { start: number; end: number; text: string }[] = [];
  for (let token = scanner.scan(); token !== TokenType.EOS; token = scanner.scan()) {
    if (token !== TokenType.Styles) continue;
    const [start, end] = [scanner.getTokenOffset(), scanner.getTokenEnd()];
    found.push({ start, end, text: blank(text.slice(0, start)) + text.slice(start, end) });
  }
  return found;
}

/**
 * The editor has one caret and no tab stops. It lands on the first stop, and the text a stop
 * suggests is left out.
 */
export function plain(snippet: string) {
  const stop = /\\([$}\\])|\$(\d+)|\$\{(\d+)(?:[:|][^}]*)?\}/g;
  let first = 0;
  for (const [, , bare, braced] of snippet.matchAll(stop)) {
    const number = Number(bare ?? braced);
    if (number && (!first || number < first)) first = number;
  }
  let text = "";
  let caret: number | undefined;
  let last = 0;
  for (const match of snippet.matchAll(stop)) {
    const [whole, escaped, bare, braced] = match;
    text += snippet.slice(last, match.index) + (escaped ?? "");
    if (!escaped && caret === undefined && Number(bare ?? braced) === first) caret = text.length;
    last = match.index + whole.length;
  }
  return { text: text + snippet.slice(last), caret };
}

const words = (
  contents: Hover["contents"] | CompletionItem["documentation"] | Diagnostic["message"],
): string =>
  !contents
    ? ""
    : typeof contents === "string"
      ? contents
      : Array.isArray(contents)
        ? contents.map(words).filter(Boolean).join("\n\n")
        : "language" in contents
          ? "```" + contents.language + "\n" + contents.value + "\n```"
          : contents.value;

async function problems(mode: Mode, doc: TextDocument) {
  return (await mode.check?.(doc))
    ?.map((problem) => ({
      start: doc.offsetAt(problem.range.start),
      end: doc.offsetAt(problem.range.end),
      message: words(problem.message),
      code: problem.code === undefined ? mode.name : `${mode.name}(${problem.code})`,
      severity:
        problem.severity === 1
          ? ("error" as const)
          : problem.severity === 2
            ? ("warning" as const)
            : ("hint" as const),
    }))
    .sort((a, b) => a.start - b.start);
}

export async function answer(request: Request) {
  let mode = modes[request.language];
  let text = request.text;
  const open = (mode: Mode, text: string) =>
    TextDocument.create("file:///" + encodeURIComponent(request.name), mode.name, 0, text);
  if (request.language === "html") {
    const all = sheets(text);
    if (request.kind === "check") {
      const found = await Promise.all(all.map((sheet) => problems(styles, open(styles, sheet.text))));
      return found.flatMap((list) => list ?? []);
    }
    const sheet =
      "position" in request &&
      all.find(({ start, end }) => request.position >= start && request.position <= end);
    if (sheet) {
      mode = styles;
      text = sheet.text;
    }
  }
  const doc = open(mode, text);
  const range = ({ start, end }: Range) => ({ start: doc.offsetAt(start), end: doc.offsetAt(end) });
  const at = "position" in request ? doc.positionAt(request.position) : undefined;
  const options = ({ tabSize, spaces }: FormatOptions) => ({ tabSize, insertSpaces: spaces });

  switch (request.kind) {
    case "check":
      return problems(mode, doc);
    case "complete": {
      const list = await mode.complete(doc, at!);
      // A value that a property takes in two places is listed for each of them.
      const seen = new Set<string>();
      return (
        list && {
          incomplete: list.isIncomplete,
          items: list.items.flatMap((item): Completion[] => {
            const edit = item.textEdit;
            const insert = edit?.newText ?? item.insertText ?? item.label;
            if (seen.has(item.label + "\0" + insert)) return [];
            seen.add(item.label + "\0" + insert);
            const documentation = words(item.documentation);
            const snippet = item.insertTextFormat === InsertTextFormat.Snippet && plain(insert);
            return [
              {
                label: item.label,
                kind: (item.kind && (mode.kinds?.[item.kind] ?? kinds[item.kind])) || "word",
                detail: item.detail,
                sort: item.sortText,
                filter: item.filterText,
                insert: snippet ? snippet.text : insert,
                caret: snippet ? snippet.caret : undefined,
                range: edit && range("range" in edit ? edit.range : edit.replace),
                deprecated: item.tags?.includes(1) || undefined,
                retrigger:
                  item.command?.command === "editor.action.triggerSuggest" ||
                  // A JSON key whose value is left open.
                  (snippet && snippet.text.slice(0, snippet.caret).endsWith('": ')) ||
                  undefined,
                data: documentation ? ({ documentation } satisfies CompletionDetail) : undefined,
              },
            ];
          }),
        }
      );
    }
    case "hover": {
      const hover = await mode.hover(doc, at!);
      const documentation = words(hover?.contents);
      return documentation
        ? {
            ...(hover?.range
              ? range(hover.range)
              : { start: request.position, end: request.position + 1 }),
            documentation,
          }
        : undefined;
    }
    case "highlights":
      return mode
        .highlights?.(doc, at!)
        .map((highlight) => ({ ...range(highlight.range), write: highlight.kind === 3 }));
    case "format":
      return mode
        .format(doc, options(request.format))
        .map((edit) => ({ ...range(edit.range), text: edit.newText }));
    case "closeTag": {
      const tag = mode.closeTag?.(doc, at!);
      return tag ? plain(tag).text : undefined;
    }
  }
}

self.onmessage = async ({ data: request }: MessageEvent<Request>) => {
  const reply: Reply = { id: request.id };
  try {
    reply.result = await answer(request);
  } catch {
    // A request the service fails on gets no result, like one it has nothing to say to.
  }
  self.postMessage(reply);
};
