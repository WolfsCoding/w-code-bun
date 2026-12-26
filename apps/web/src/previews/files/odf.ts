import { listNumber, hasContent, slide, type Block, type Mark, type Run } from "./blocks";
import { attr, kid, kids, resolvePath, type Package } from "./package";
import { grid, type SheetData } from "./sheet";

/** Text and spreadsheet documents share their way to write a paragraph. */
function reader(styles: Map<string, Element>) {
  function marksOf(name: string | undefined): Mark[] {
    const look = kid(styles.get(name ?? ""), "text-properties");
    const place = attr(look, "text-position") ?? "";
    const line = (name: string) => !["none", undefined].includes(attr(look, name));
    const marks: [boolean, Mark][] = [
      [/^(bold|[6-9]00)$/.test(attr(look, "font-weight") ?? ""), "strong"],
      [attr(look, "font-style") === "italic", "em"],
      [line("text-underline-style"), "u"],
      [line("text-line-through-style"), "s"],
      [/^(super|[1-9])/.test(place), "sup"],
      [/^(sub|-)/.test(place), "sub"],
    ];
    return marks.flatMap(([set, mark]) => (set ? mark : []));
  }
  function read(node: Element, runs: Run[], after: Block[], look: Pick<Run, "marks" | "href">) {
    for (const child of node.childNodes) {
      if (child.nodeType === Node.TEXT_NODE) {
        // Line breaks and more than one space in the XML count as one space.
        const text = child.textContent?.replace(/\s+/g, " ");
        if (text) runs.push({ ...look, text });
      }
      // Drawings carry a title and a description that are not part of the page.
      if (!(child instanceof Element) || child.namespaceURI?.includes(":svg")) continue;
      switch (child.localName) {
        case "s":
          runs.push({ ...look, text: " ".repeat(Math.min(1000, Number(attr(child, "c") ?? 1))) });
          break;
        case "p":
          // A drawing in the line has paragraphs of its own.
          if (runs.length) runs.push({ text: "\n" });
          read(child, runs, after, look);
          break;
        case "tab":
          runs.push({ ...look, text: "\t" });
          break;
        case "line-break":
          runs.push({ ...look, text: "\n" });
          break;
        case "a": {
          const href = attr(child, "href") ?? "";
          read(child, runs, after, /^(https?|mailto):/i.test(href) ? { ...look, href } : look);
          break;
        }
        case "span":
          read(child, runs, after, {
            ...look,
            marks: [...new Set([...(look.marks ?? []), ...marksOf(attr(child, "style-name"))])],
          });
          break;
        case "note": {
          const label = kid(child, "note-citation")?.textContent ?? "*";
          runs.push({ text: label, marks: ["sup"] });
          const body = kid(child, "note-body");
          if (body) after.push(...blocks(body).map((block) => ({ ...block, marker: label, depth: 0 })));
          break;
        }
        case "frame":
          frame(child, runs, after);
          break;
        case "annotation":
        case "script":
        case "tracked-changes":
          break;
        default:
          read(child, runs, after, look);
      }
    }
  }
  function frame(node: Element, runs: Run[], after: Block[]) {
    const box = kid(node, "text-box");
    const table = kid(node, "table");
    if (box) after.push(...blocks(box));
    else if (table) after.push(...blocks(node));
    else {
      // The first one the browser can draw. The others are copies in older formats.
      const paths = kids(node, "image").map((image) => attr(image, "href") ?? "");
      const path = paths.find((path) => /\.(png|jpe?g|gif|svg|webp|bmp)$/i.test(path)) ?? paths[0];
      if (path) runs.push({ picture: resolvePath("", path) });
    }
  }
  function text(node: Element, more: Partial<Extract<Block, { kind: "text" }>> = {}): Block[] {
    const runs: Run[] = [];
    const after: Block[] = [];
    read(node, runs, after, { marks: node.localName === "h" ? [] : marksOf(attr(node, "style-name")) });
    const align = attr(
      kid(styles.get(attr(node, "style-name") ?? ""), "paragraph-properties"),
      "text-align",
    );
    const block: Block = {
      kind: "text",
      runs,
      align: align === "center" ? align : align === "end" || align === "right" ? "right" : undefined,
      ...more,
    };
    return hasContent(runs) ? [block, ...after] : after;
  }
  function list(node: Element, depth: number, name?: string): Block[] {
    const style = attr(node, "style-name") ?? name;
    const level = kids(styles.get(style ?? "")).find(
      (item) => attr(item, "level") === String(depth + 1),
    );
    const numbered = level?.localName === "list-level-style-number";
    let count = Number(attr(level, "start-value") ?? 1);
    return kids(node, "list-item").flatMap((item) => {
      const marker = numbered
        ? (attr(level, "num-prefix") ?? "") +
          listNumber(count++, attr(level, "num-format") ?? "1") +
          (attr(level, "num-suffix") ?? "")
        : "•";
      let first = true;
      return kids(item).flatMap((child) => {
        if (child.localName === "list") return list(child, depth + 1, style);
        const blocks = ["p", "h"].includes(child.localName)
          ? text(child, { marker: first ? marker : "", depth })
          : [];
        first = false;
        return blocks;
      });
    });
  }
  const blocks = (parent: Element) => kids(parent).flatMap(block);
  function block(node: Element): Block[] {
    switch (node.localName) {
      case "p":
        return text(node);
      case "h":
        return text(node, { level: Math.min(6, Number(attr(node, "outline-level") ?? 1)) });
      case "list":
        return list(node, 0);
      case "frame": {
        const runs: Run[] = [];
        const after: Block[] = [];
        frame(node, runs, after);
        return runs.length ? [{ kind: "text", runs }, ...after] : after;
      }
      case "table":
        return [
          {
            kind: "table",
            rows: rowsOf(node).map((row) =>
              kids(row, "table-cell").map((cell) => ({
                blocks: blocks(cell),
                columns: Number(attr(cell, "number-columns-spanned") ?? 1),
              })),
            ),
          },
        ];
      case "annotation":
      case "tracked-changes":
      case "forms":
      case "sequence-decls":
      case "notes":
        return [];
      default:
        return blocks(node);
    }
  }
  return { blocks, block, read };
}
const rowsOf = (table: Element): Element[] =>
  kids(table).flatMap((node) =>
    node.localName === "table-row"
      ? node
      : /^table-(header-rows|rows|row-group)$/.test(node.localName)
        ? rowsOf(node)
        : [],
  );

async function open(file: Package) {
  const manifest = await file.xml("META-INF/manifest.xml");
  if (manifest?.getElementsByTagNameNS("*", "encryption-data").length)
    throw Error("This file is protected with a password.");
  const [content, shared] = await Promise.all([file.main("content.xml"), file.xml("styles.xml")]);
  const named = [...kids(kid(shared, "styles")), ...kids(kid(content, "automatic-styles"))].map(
    (style) => [attr(style, "name") ?? "", style] as const,
  );
  return { body: kids(kid(content, "body"))[0], ...reader(new Map(named)) };
}
export async function readOdt(file: Package) {
  const { body, blocks } = await open(file);
  return body ? blocks(body) : [];
}
export async function readOdp(file: Package) {
  const { body, block } = await open(file);
  return kids(body, "page").flatMap((page, i) =>
    slide(
      `Slide ${i + 1}`,
      kids(page).flatMap((shape): Block[] => {
        const type = attr(shape, "class");
        if (["notes", "page-number", "date-time", "footer"].includes(type ?? shape.localName)) return [];
        const found = block(shape);
        return type === "title" ? found.map((block) => ({ ...block, level: 2 })) : found;
      }),
    ),
  );
}

export async function readOds(
  file: Package,
): Promise<{ name: string; load: () => Promise<SheetData> }[]> {
  const { body, read } = await open(file);
  return kids(body, "table").map((table, i) => ({
    name: attr(table, "name") ?? `Sheet ${i + 1}`,
    async load() {
      const sheet = grid();
      let row = 0;
      for (const node of rowsOf(table)) {
        const repeated = Number(attr(node, "number-rows-repeated") ?? 1);
        const cells: [column: number, text: string][] = [];
        let column = 0;
        for (const cell of kids(node)) {
          const times = Number(attr(cell, "number-columns-repeated") ?? 1);
          const text = kids(cell, "p").map((line) => {
            const runs: Run[] = [];
            read(line, runs, [], {});
            return runs.map((run) => run.text ?? "").join("");
          });
          // The rest of a row is one empty cell that repeats to the last column.
          if (text.length)
            for (let i = 0; i < times && sheet.fits(column + i); i++)
              cells.push([column + i, text.join("\n")]);
          column += times;
        }
        if (cells.length)
          for (let i = 0; i < repeated && sheet.open(row + i); i++)
            for (const [column, text] of cells) sheet.set(row + i, column, text);
        row += repeated;
      }
      return sheet.done();
    },
  }));
}
