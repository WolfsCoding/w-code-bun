import type {
  Parents,
  PhrasingContent,
  Root,
  RootContent,
  TableCell,
  TableContent,
  TableRow,
} from "mdast";

/** Notes where the box of each task stands, so that a click can change the text it was read from. */
export function remarkTasks() {
  return (tree: Root, file: { value: unknown }) => {
    const source = String(file.value);
    (function visit(parent: Parents) {
      for (const node of parent.children) {
        if (node.type === "listItem" && typeof node.checked === "boolean") {
          const start = node.position!.start.offset!;
          const marker = /^(?:[-*+]|\d+[.)])[\s>]*(?=\[)/.exec(source.slice(start));
          if (marker) node.data = { hProperties: { "data-task": start + marker[0].length } };
        }
        if ("children" in node) visit(node);
      }
    })(tree);
  };
}
/** Ticks or clears the box at `at`, or gives nothing when there is none. */
export function setTask(source: string, at: number, done: boolean) {
  if (!/^\[[ xX\n\t]\]/.test(source.slice(at))) return;
  return source.slice(0, at + 1) + (done ? "x" : " ") + source.slice(at + 2);
}

const blocks = new Set(
  "ADDRESS ARTICLE BLOCKQUOTE CENTER DD DETAILS DIV DL DT FIGURE FIGCAPTION H1 H2 H3 H4 H5 H6 LI OL P PRE SECTION SUMMARY TR UL".split(
    " ",
  ),
);
const left = new Set(["HEAD", "IFRAME", "NOSCRIPT", "OBJECT", "SCRIPT", "STYLE", "TEMPLATE"]);

/** The text, images, links and tables of an HTML block. Its layout and all else stay out. */
function readHtml(html: string): RootContent[] {
  // A parsed document runs no scripts and loads nothing.
  const { body } = new DOMParser().parseFromString(html, "text/html");
  const result: RootContent[] = [];
  let line: PhrasingContent[] = [];
  function end() {
    if (line.some((node) => node.type !== "break" && (node.type !== "text" || node.value.trim())))
      result.push({ type: "paragraph", children: line });
    line = [];
  }
  function inline(element: Element): PhrasingContent[] {
    const outer = line;
    line = [];
    element.childNodes.forEach(read);
    const inside = line;
    line = outer;
    return inside;
  }
  function table(element: HTMLTableElement): TableContent[] {
    return Array.from(element.rows, (row): TableRow => ({
      type: "tableRow",
      children: Array.from(row.cells, (cell): TableCell => {
        const before = result.length;
        const own = inline(cell);
        // Paragraphs in a cell become its lines.
        const parts = result.splice(before) as { children: PhrasingContent[] }[];
        const lines = [...parts.map((part) => part.children), own].filter((part) => part.length);
        return {
          type: "tableCell",
          children: lines.flatMap((part, i) => (i ? [{ type: "break" }, ...part] : part)),
        };
      }),
    }));
  }
  function read(node: ChildNode) {
    if (node instanceof Text) {
      const value = node.data.replace(/\s+/g, " ");
      if (value) line.push({ type: "text", value });
    }
    if (!(node instanceof Element) || left.has(node.tagName)) return;
    if (node instanceof HTMLImageElement) {
      const width = Number(node.getAttribute("width"));
      line.push({
        type: "image",
        url: node.getAttribute("src") ?? "",
        alt: node.alt,
        ...(width > 0 && { data: { hProperties: { width } } }),
      });
    } else if (node instanceof HTMLTableElement) {
      end();
      result.push({ type: "table", children: table(node) as TableRow[] });
    } else if (node.tagName === "BR") line.push({ type: "break" });
    else if (node instanceof HTMLAnchorElement)
      line.push({ type: "link", url: node.getAttribute("href") ?? "", children: inline(node) });
    else if (node.tagName === "CODE") line.push({ type: "inlineCode", value: node.textContent ?? "" });
    else if (["B", "STRONG"].includes(node.tagName))
      line.push({ type: "strong", children: inline(node) });
    else {
      const block = blocks.has(node.tagName);
      if (block) end();
      node.childNodes.forEach(read);
      if (block) end();
    }
  }
  body.childNodes.forEach(read);
  end();
  return result;
}

/** Shows what people write on GitHub: HTML with pictures in it, and each line on its own. */
export function remarkRemote() {
  return function visit(parent: Parents) {
    const inline = parent.type === "paragraph" || parent.type === "tableCell" || parent.type === "link";
    parent.children = (parent.children as RootContent[]).flatMap((node): RootContent[] => {
      if (node.type === "html") {
        if (!inline) return readHtml(node.value);
        // Between other words a tag stands alone, and the text around it is there already.
        if (!/^<img\b/i.test(node.value)) return [node];
        return readHtml(node.value).flatMap((part) => (part.type === "paragraph" ? part.children : []));
      }
      if (node.type === "text" && node.value.includes("\n"))
        return node.value
          .split(/\r?\n/)
          .flatMap((value, i) => [
            ...(i ? [{ type: "break" } as const] : []),
            ...(value ? [{ type: "text", value } as const] : []),
          ]);
      if ("children" in node) visit(node);
      return [node];
    }) as typeof parent.children;
  };
}
