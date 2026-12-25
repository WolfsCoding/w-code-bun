import { fromMarkdown } from "mdast-util-from-markdown";
import type { Definition, Nodes, PhrasingContent } from "mdast";

// Adapted from T3 Code's packages/issue-tracker-jira/src/server/adf.ts, without its merge of an edit:
// Jira's rich text (Atlassian Document Format) becomes Markdown to read, and a new issue's Markdown
// becomes only nodes that Jira accepts in that place. Jira refuses a whole document over one bad node.
export type AdfNode = {
  type: string;
  text?: string;
  attrs?: Record<string, unknown>;
  marks?: Mark[];
  content?: AdfNode[];
};
type Mark = { type: string; attrs?: Record<string, unknown> };

const isNode = (value: unknown): value is AdfNode =>
  typeof value === "object" && value !== null && "type" in value && typeof value.type === "string";
const children = (node: AdfNode) => (Array.isArray(node.content) ? node.content.filter(isNode) : []);
function attr(node: { attrs?: Record<string, unknown> }, key: string) {
  const value = node.attrs?.[key];
  return typeof value === "string" ? value : "";
}

const attachment = "_(attachment, open in Jira to view)_";
/** Characters that are only text in Jira and syntax in Markdown. `_` inside a word is neither. */
const escape = (text: string) =>
  text.replace(/[\\`*~[\]<&]|(?<![\p{L}\p{N}])_|_(?![\p{L}\p{N}])/gu, "\\$&");
const escapeLineStarts = (text: string) =>
  text.replace(/^([ \t]*)([#>+=-])/gm, "$1\\$2").replace(/^([ \t]*\d+)([.)])/gm, "$1\\$2");
/** Longer than any run of backticks in the code, which would otherwise end it. */
const fence = (code: string, least: number) =>
  "`".repeat(Math.max(least, ...(code.match(/`+/g) ?? []).map((run) => run.length + 1)));
function linked(text: string, marks: Mark[]) {
  const link = marks.find((mark) => mark.type === "link");
  const href = link && attr(link, "href");
  return href ? `[${text}](<${href.replace(/[\\<>]/g, "\\$&").replace(/\s/g, "%20")}>)` : text;
}

function inline(node: AdfNode): string {
  const { text = "", marks = [] } = node;
  switch (node.type) {
    case "text": {
      if (marks.some((mark) => mark.type === "code")) {
        const pad = /^`|`$/.test(text) ? " " : "";
        const ticks = fence(text, 1);
        return linked(ticks + pad + text + pad + ticks, marks);
      }
      // A mark next to a space does not close, so spaces at the edges stay outside.
      const [, before, core, after] = /^(\s*)(.*?)(\s*)$/su.exec(text)!;
      if (!core) return text;
      let marked = escape(core);
      for (const { type } of marks) {
        if (type === "strong") marked = `**${marked}**`;
        else if (type === "em") marked = `*${marked}*`;
        else if (type === "strike") marked = `~~${marked}~~`;
      }
      return before + linked(marked, marks) + after;
    }
    case "hardBreak":
      return "\\\n";
    case "mention":
      return attr(node, "text") || "@someone";
    case "emoji":
      return attr(node, "text") || attr(node, "shortName");
    case "status":
      return attr(node, "text");
    case "inlineCard":
      return attr(node, "url");
    case "date": {
      const date = new Date(Number(node.attrs?.timestamp));
      return Number.isNaN(date.getTime()) ? "" : date.toISOString().slice(0, 10);
    }
    case "mediaInline":
      return attachment;
    default:
      return inlines(node);
  }
}
const inlines = (node: AdfNode): string => children(node).map(inline).join("");
const indent = (text: string, prefix: string) =>
  text
    .split("\n")
    .map((line) => (line ? prefix + line : prefix.trimEnd()))
    .join("\n");
function list(node: AdfNode, marker: (at: number) => string) {
  return children(node)
    .map((item, at) => {
      const lead = marker(at);
      return lead + indent(blocks(children(item)), " ".repeat(lead.length)).slice(lead.length);
    })
    .join("\n");
}
function table(node: AdfNode) {
  const rows = children(node).map((row) =>
    children(row).map((cell) =>
      blocks(children(cell))
        .replace(/\\?\n+/g, " ")
        .replaceAll("|", "\\|"),
    ),
  );
  const width = Math.max(0, ...rows.map((row) => row.length));
  if (!width) return "";
  const line = (cells: string[]) =>
    `| ${[...cells, ...Array<string>(width - cells.length).fill("")].join(" | ")} |`;
  return [line(rows[0]), line(Array<string>(width).fill("---")), ...rows.slice(1).map(line)].join("\n");
}
function block(node: AdfNode): string {
  switch (node.type) {
    case "paragraph":
      return escapeLineStarts(inlines(node));
    case "heading":
      return "#".repeat(Math.min(6, Math.max(1, Number(node.attrs?.level) || 1))) + " " + inlines(node);
    case "bulletList":
      return list(node, () => "- ");
    case "orderedList":
      return list(node, (at) => `${(Number(node.attrs?.order) || 1) + at}. `);
    case "taskList":
      return children(node)
        .map((item) => `- [${item.attrs?.state === "DONE" ? "x" : " "}] ${inlines(item)}`)
        .join("\n");
    case "codeBlock": {
      const code = children(node)
        .map((child) => child.text ?? "")
        .join("");
      const ticks = fence(code, 3);
      return `${ticks}${attr(node, "language")}\n${code}\n${ticks}`;
    }
    case "blockquote":
    case "panel":
      return indent(blocks(children(node)), "> ");
    case "rule":
      return "---";
    case "expand":
    case "nestedExpand": {
      const title = attr(node, "title");
      return (title && `**${escape(title)}**\n\n`) + blocks(children(node));
    }
    case "table":
      return table(node);
    case "mediaSingle":
    case "mediaGroup":
      return attachment;
    case "blockCard":
    case "embedCard":
      return attr(node, "url");
    default:
      return node.content ? blocks(children(node)) : inline(node);
  }
}
const blocks = (nodes: AdfNode[]): string => nodes.map(block).filter(Boolean).join("\n\n");

export function adfToMarkdown(document: unknown): string {
  if (typeof document === "string") return document;
  return isNode(document) ? blocks(children(document)) : "";
}

const written = new Set(
  "doc paragraph heading bulletList orderedList listItem codeBlock blockquote rule text hardBreak".split(
    " ",
  ),
);
const markedAs = new Set(["link", "code", "strong", "em"]);
/** Whether `markdownToAdf` can write all of a document again, so that an edit loses nothing. */
export const keepsAsMarkdown = (document: unknown): boolean =>
  !isNode(document) ||
  (written.has(document.type) &&
    (document.marks ?? []).every(({ type }) => markedAs.has(type)) &&
    children(document).every(keepsAsMarkdown));

/** Jira takes one mark of a type, and next to code only a link. */
function text(value: string, marks: Mark[]): AdfNode[] {
  const code = marks.some((mark) => mark.type === "code");
  const kept = marks.filter(
    (mark, at) =>
      marks.findIndex((other) => other.type === mark.type) === at &&
      (!code || mark.type === "code" || mark.type === "link"),
  );
  return value ? [{ type: "text", text: value, ...(kept.length && { marks: kept }) }] : [];
}

export function markdownToAdf(markdown: string) {
  const root = fromMarkdown(markdown);
  const definitions = new Map<string, Definition>();
  const collect = (node: Nodes) => {
    if (node.type === "definition" && !definitions.has(node.identifier))
      definitions.set(node.identifier, node);
    if ("children" in node) node.children.forEach(collect);
  };
  collect(root);

  function phrase(node: PhrasingContent, marks: Mark[]): AdfNode[] {
    const within = (...more: Mark[]) =>
      "children" in node ? node.children.flatMap((child) => phrase(child, [...marks, ...more])) : [];
    const link = (href = ""): Mark[] =>
      /^(https?|mailto):/i.test(href) ? [{ type: "link", attrs: { href } }] : [];
    switch (node.type) {
      case "text":
      case "html":
        return text(node.value, marks);
      case "inlineCode":
        return text(node.value, [...marks, { type: "code" }]);
      case "strong":
        return within({ type: "strong" });
      case "emphasis":
        return within({ type: "em" });
      case "link":
        return within(...link(node.url));
      case "linkReference":
        return within(...link(definitions.get(node.identifier)?.url));
      case "image":
        return text(node.alt || node.url, [...marks, ...link(node.url)]);
      case "imageReference": {
        const url = definitions.get(node.identifier)?.url;
        return text(node.alt || url || "", [...marks, ...link(url)]);
      }
      case "break":
        return [{ type: "hardBreak" }];
      default:
        return within();
    }
  }
  const paragraph = (nodes: PhrasingContent[]): AdfNode => ({
    type: "paragraph",
    content: nodes.flatMap((node) => phrase(node, [])),
  });
  /** Inside a list or a quote Jira takes only text, lists and code. */
  function convert(node: Nodes, nested: boolean): AdfNode[] {
    const inside = (all: Nodes[]) => all.flatMap((child) => convert(child, true));
    switch (node.type) {
      case "paragraph":
        return [paragraph(node.children)];
      case "heading": {
        const line = paragraph(node.children);
        return [nested ? line : { ...line, type: "heading", attrs: { level: node.depth } }];
      }
      case "code":
        return [
          {
            type: "codeBlock",
            ...(node.lang && { attrs: { language: node.lang } }),
            content: text(node.value, []),
          },
        ];
      case "thematicBreak":
        return nested ? [] : [{ type: "rule" }];
      case "blockquote":
        return nested ? inside(node.children) : [{ type: "blockquote", content: inside(node.children) }];
      case "list":
        return [
          {
            type: node.ordered ? "orderedList" : "bulletList",
            ...(node.ordered && { attrs: { order: node.start ?? 1 } }),
            content: node.children.map((item) => {
              const content = inside(item.children);
              return {
                type: "listItem",
                content:
                  content[0]?.type === "paragraph"
                    ? content
                    : [{ type: "paragraph", content: [] }, ...content],
              };
            }),
          },
        ];
      case "html":
        return [{ type: "paragraph", content: text(node.value, []) }];
      default:
        return [];
    }
  }
  return {
    version: 1,
    type: "doc",
    content: root.children.flatMap((child) => convert(child, false)),
  };
}
