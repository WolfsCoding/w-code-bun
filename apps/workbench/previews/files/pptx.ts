import { hasContent, slide as slideOf, type Block, type Mark, type Run } from "./blocks";
import { attr, kid, kids, mainPart, relation, type Package, type Relations } from "./package";

function paragraphs(body: Element | undefined, relations: Relations, listed: boolean): Block[] {
  return kids(body, "p").flatMap((node): Block[] => {
    const runs = kids(node).flatMap((child): Run[] => {
      if (child.localName === "br") return [{ text: "\n" }];
      if (child.localName !== "r" && child.localName !== "fld") return [];
      const look = kid(child, "rPr");
      const set = (name: string) => ["1", "true"].includes(attr(look, name) ?? "");
      const under = attr(look, "u");
      const marks: Mark[] = [
        ...(set("b") ? ["strong" as const] : []),
        ...(set("i") ? ["em" as const] : []),
        ...(under && under !== "none" ? ["u" as const] : []),
      ];
      const click = kid(look, "hlinkClick");
      const link = click && relations.get(relation(click));
      return [
        {
          text: kid(child, "t")?.textContent ?? "",
          marks,
          href: link?.external ? link.target : undefined,
        },
      ];
    });
    if (!hasContent(runs)) return [];
    const look = kid(node, "pPr");
    const bullet = kid(look, "buChar") || kid(look, "buAutoNum") || (listed && !kid(look, "buNone"));
    const depth = Number(attr(look, "lvl") ?? 0);
    return [{ kind: "text", runs, ...(bullet ? { marker: "•", depth } : {}) }];
  });
}

export async function readPptx(file: Package): Promise<Block[]> {
  const path = await mainPart(file, "ppt/presentation.xml");
  const [show, links] = await Promise.all([file.main(path), file.relations(path)]);
  const slides = kids(kid(show, "sldIdLst")).flatMap((node) => links.get(relation(node))?.target ?? []);
  const parts = await Promise.all(
    slides.map(async (slide, i): Promise<Block[]> => {
      const [page, relations] = await Promise.all([file.main(slide), file.relations(slide)]);
      const titles: Block[] = [];
      const rest: Block[] = [];
      function read(tree?: Element) {
        for (const node of kids(tree))
          if (node.localName === "grpSp") read(node);
          else if (node.localName === "AlternateContent") read(kid(node, "Choice"));
          else if (node.localName === "sp") {
            const place = kid(node, "nvSpPr", "nvPr", "ph");
            const type = attr(place, "type");
            // The number, date and footer repeat on every slide.
            if (type === "sldNum" || type === "dt" || type === "ftr") continue;
            const listed = !!place && (!type || type === "body" || type === "obj");
            const text = paragraphs(kid(node, "txBody"), relations, listed);
            if (type === "title" || type === "ctrTitle")
              titles.push(...text.map((block) => ({ ...block, level: 2 })));
            else rest.push(...text);
          } else if (node.localName === "pic") {
            const picture = kid(node, "blipFill", "blip");
            const target = picture && relations.get(relation(picture, "embed"))?.target;
            if (target) rest.push({ kind: "text", runs: [{ picture: target }] });
          } else if (node.localName === "graphicFrame") {
            const table = kid(node, "graphic", "graphicData", "tbl");
            if (table)
              rest.push({
                kind: "table",
                rows: kids(table, "tr").map((row) =>
                  kids(row, "tc")
                    .filter((cell) => !["1", "true"].includes(attr(cell, "hMerge") ?? ""))
                    .map((cell) => ({
                      blocks: paragraphs(kid(cell, "txBody"), relations, false),
                      columns: Number(attr(cell, "gridSpan") ?? 1),
                    })),
                ),
              });
          }
      }
      read(kid(page, "cSld", "spTree"));
      const hidden = ["0", "false"].includes(attr(page, "show") ?? "");
      return slideOf(`Slide ${i + 1}${hidden ? " (hidden)" : ""}`, [...titles, ...rest]);
    }),
  );
  return parts.flat();
}
