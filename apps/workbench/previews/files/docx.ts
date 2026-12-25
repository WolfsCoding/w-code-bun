import { listNumber, hasContent, type Block, type Mark, type Run } from "./blocks";
import { all, attr, kid, kids, mainPart, on, relation, type Package } from "./package";

type Numbering = { id: string; depth: number };
type Style = { level?: number; numbering?: Partial<Numbering>; based?: string };
type Level = { format: string; text: string; start: number };

const numberingOf = (properties?: Element): Partial<Numbering> | undefined => {
  const node = kid(properties, "numPr");
  if (!node) return;
  const depth = attr(kid(node, "ilvl"), "val");
  return { id: attr(kid(node, "numId"), "val"), depth: depth ? Number(depth) : undefined };
};
function levelOf(name: string, properties?: Element) {
  const named = /^heading (\d)/i.exec(name)?.[1];
  if (named) return Math.min(6, Number(named));
  if (/^title$/i.test(name)) return 1;
  const outline = attr(kid(properties, "outlineLvl"), "val");
  return outline && Number(outline) < 9 ? Math.min(6, Number(outline) + 1) : undefined;
}

export async function readDocx(file: Package): Promise<Block[]> {
  const path = await mainPart(file, "word/document.xml");
  const relations = await file.relations(path);
  const part = async (type: string) => {
    const target = [...relations.values()].find((item) => item.type === type)?.target;
    return target ? await file.xml(target) : undefined;
  };
  const [page, styleList, numberList] = await Promise.all([
    file.main(path),
    part("styles"),
    part("numbering"),
  ]);
  const styles = new Map<string, Style>(
    kids(styleList, "style").map((node) => [
      attr(node, "styleId") ?? "",
      {
        level: levelOf(attr(kid(node, "name"), "val") ?? "", kid(node, "pPr")),
        numbering: numberingOf(kid(node, "pPr")),
        based: attr(kid(node, "basedOn"), "val"),
      },
    ]),
  );
  function styleOf(id: string | undefined, steps = 0): Style {
    const own = styles.get(id ?? "");
    if (!own || steps > 20) return {};
    const base = styleOf(own.based, steps + 1);
    const numbering = own.numbering && { ...base.numbering, ...own.numbering };
    return { level: own.level ?? base.level, numbering: numbering ?? base.numbering };
  }

  const lists = new Map(
    kids(numberList, "abstractNum").map((node) => [
      attr(node, "abstractNumId"),
      kids(node, "lvl").map((level): Level => ({
        format: attr(kid(level, "numFmt"), "val") ?? "decimal",
        text: attr(kid(level, "lvlText"), "val") ?? "",
        start: Number(attr(kid(level, "start"), "val") ?? 1),
      })),
    ]),
  );
  const numbers = new Map(
    kids(numberList, "num").map((node) => [
      attr(node, "numId"),
      {
        list: attr(kid(node, "abstractNumId"), "val"),
        restarts: kids(node, "lvlOverride").some((level) => kid(level, "startOverride")),
      },
    ]),
  );
  const counts = new Map<string | undefined, (number | undefined)[]>();
  const begun = new Set<string>();
  function markerOf({ id = "0", depth = 0 }: Partial<Numbering>) {
    const number = numbers.get(id);
    const levels = lists.get(number?.list);
    const level = levels?.[depth];
    if (!number || !levels || !level) return;
    if (number.restarts && !begun.has(id)) counts.delete(number.list);
    begun.add(id);
    const count = counts.get(number.list) ?? [];
    counts.set(number.list, count);
    count[depth] = (count[depth] ?? level.start - 1) + 1;
    count.length = depth + 1;
    if (level.format === "bullet") return "•";
    if (level.format === "none") return;
    return level.text.replace(/%(\d)/g, (_, digit) => {
      const at = Number(digit) - 1;
      return listNumber(count[at] ?? levels[at]?.start ?? 1, levels[at]?.format ?? "");
    });
  }

  function marksOf(properties?: Element): Mark[] {
    const raised = attr(kid(properties, "vertAlign"), "val");
    const marks: [boolean, Mark][] = [
      [on(kid(properties, "b")), "strong"],
      [on(kid(properties, "i")), "em"],
      [on(kid(properties, "u")), "u"],
      [on(kid(properties, "strike")) || on(kid(properties, "dstrike")), "s"],
      [raised === "superscript", "sup"],
      [raised === "subscript", "sub"],
    ];
    return marks.flatMap(([set, mark]) => (set ? mark : []));
  }
  /** Adds what a paragraph holds to `runs`. The text of a box in it stands after it in `boxes`. */
  function read(node: Element, runs: Run[], boxes: Block[], look: Pick<Run, "marks" | "href">) {
    for (const child of kids(node)) {
      const text = (text: string) => runs.push({ ...look, text });
      switch (child.localName) {
        case "r":
          if (!on(kid(child, "rPr", "vanish")))
            read(child, runs, boxes, { ...look, marks: marksOf(kid(child, "rPr")) });
          break;
        case "t":
          text(child.textContent);
          break;
        case "tab":
          text("\t");
          break;
        case "br":
        case "cr":
          if (attr(child, "type") !== "page") text("\n");
          break;
        case "noBreakHyphen":
          text("\u2011");
          break;
        case "oMath":
        case "oMathPara":
          text(child.textContent);
          break;
        case "footnoteReference":
        case "endnoteReference":
          runs.push({ text: attr(child, "id"), marks: ["sup"] });
          break;
        case "hyperlink": {
          const link = relations.get(relation(child));
          read(child, runs, boxes, link?.external ? { ...look, href: link.target } : look);
          break;
        }
        case "AlternateContent":
          // The same thing twice, for newer and older programs.
          read((kid(child, "Choice") ?? kid(child, "Fallback"))!, runs, boxes, look);
          break;
        case "drawing":
        case "pict":
        case "object": {
          const box = all(child, "txbxContent")[0];
          if (box) boxes.push(...blocks(box));
          else
            for (const picture of [...all(child, "blip"), ...all(child, "imagedata")]) {
              const id = relation(picture, "embed") || relation(picture);
              const target = relations.get(id)?.target;
              if (target) runs.push({ picture: target });
            }
          break;
        }
        case "del":
        case "moveFrom":
        case "pPr":
        case "rPr":
          break;
        case "ins":
        case "moveTo":
        case "smartTag":
        case "sdt":
        case "sdtContent":
        case "fldSimple":
        case "dir":
        case "bdo":
          read(child, runs, boxes, look);
      }
    }
  }
  function blocks(parent: Element): Block[] {
    return kids(parent).flatMap((node): Block[] => {
      if (node.localName === "tbl")
        return [
          {
            kind: "table",
            rows: kids(node, "tr").map((row) =>
              kids(row, "tc").map((cell) => ({
                blocks: blocks(cell),
                columns: Number(attr(kid(cell, "tcPr", "gridSpan"), "val") ?? 1),
              })),
            ),
          },
        ];
      if (["sdt", "sdtContent", "ins", "customXml"].includes(node.localName)) return blocks(node);
      if (node.localName !== "p") return [];
      const properties = kid(node, "pPr");
      const style = styleOf(attr(kid(properties, "pStyle"), "val"));
      const numbering = { ...style.numbering, ...numberingOf(properties) };
      const marker = numbering.id ? markerOf(numbering) : undefined;
      const runs: Run[] = [];
      const boxes: Block[] = [];
      read(node, runs, boxes, {});
      const align = attr(kid(properties, "jc"), "val");
      const block: Block = {
        kind: "text",
        runs,
        marker,
        depth: marker ? (numbering.depth ?? 0) : undefined,
        level: levelOf("", properties) ?? style.level,
        align: align === "center" ? align : align === "right" || align === "end" ? "right" : undefined,
      };
      return hasContent(runs) ? [block, ...boxes] : boxes;
    });
  }
  const body = blocks(kid(page, "body") ?? page);
  const notes = await Promise.all([part("footnotes"), part("endnotes")]);
  const texts = notes.flatMap((list) =>
    kids(list).flatMap((note) =>
      attr(note, "type")
        ? []
        : blocks(note).map((block) => ({ ...block, marker: attr(note, "id"), depth: 0 })),
    ),
  );
  return texts.length ? [...body, { kind: "part", title: "Notes" }, ...texts] : body;
}
