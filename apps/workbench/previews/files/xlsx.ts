import { formatNumber } from "./numberFormat";
import { attr, kid, kids, mainPart, relation, type Package } from "./package";
import { grid, type SheetData } from "./sheet";

/** The formats every spreadsheet has without naming them. */
const builtin: Record<number, string> = {
  1: "0",
  2: "0.00",
  3: "#,##0",
  4: "#,##0.00",
  9: "0%",
  10: "0.00%",
  11: "0.00E+00",
  14: "date",
  15: "d-mmm-yy",
  16: "d-mmm",
  17: "mmm-yy",
  18: "h:mm AM/PM",
  19: "h:mm:ss AM/PM",
  20: "h:mm",
  21: "h:mm:ss",
  22: "date h:mm",
  37: "#,##0",
  38: "#,##0",
  39: "#,##0.00",
  40: "#,##0.00",
  45: "mm:ss",
  46: "[h]:mm:ss",
  47: "mm:ss.0",
  48: "0.0E+0",
};
/** The text of a cell or shared string, without the reading aids of Japanese. */
const textOf = (node: Element): string =>
  kids(node)
    .map((part) =>
      part.localName === "t" ? part.textContent : part.localName === "r" ? textOf(part) : "",
    )
    .join("");

export async function readXlsx(
  file: Package,
): Promise<{ name: string; load: () => Promise<SheetData> }[]> {
  const path = await mainPart(file, "xl/workbook.xml");
  const [book, relations] = await Promise.all([file.main(path), file.relations(path)]);
  const part = async (type: string) => {
    const target = [...relations.values()].find((item) => item.type === type)?.target;
    return target ? await file.xml(target) : undefined;
  };
  const [strings, styles] = await Promise.all([part("sharedStrings"), part("styles")]);
  const texts = kids(strings, "si").map(textOf);
  const formats = new Map(
    kids(kid(styles, "numFmts")).map((node) => [
      Number(attr(node, "numFmtId")),
      attr(node, "formatCode"),
    ]),
  );
  const looks = kids(kid(styles, "cellXfs")).map((node) => {
    const id = Number(attr(node, "numFmtId") ?? 0);
    return formats.get(id) ?? builtin[id] ?? "General";
  });
  const from1904 = ["1", "true"].includes(attr(kid(book, "workbookPr"), "date1904") ?? "");

  return kids(kid(book, "sheets")).flatMap((sheet) => {
    const link = relations.get(relation(sheet));
    // A chart can be a sheet of its own.
    if (link?.type !== "worksheet") return [];
    const hidden = (attr(sheet, "state") ?? "visible") !== "visible";
    return {
      name: (attr(sheet, "name") ?? "Sheet") + (hidden ? " (hidden)" : ""),
      async load() {
        const cells = grid();
        let row = -1;
        for (const line of kids(kid(await file.main(link.target), "sheetData"), "row")) {
          row = attr(line, "r") ? Number(attr(line, "r")) - 1 : row + 1;
          if (!cells.open(row)) break;
          let column = -1;
          for (const cell of kids(line, "c")) {
            const letters = /^[A-Z]+/.exec(attr(cell, "r") ?? "")?.[0];
            column = letters
              ? [...letters].reduce((sum, letter) => sum * 26 + letter.charCodeAt(0) - 64, 0) - 1
              : column + 1;
            const value = kid(cell, "v")?.textContent ?? "";
            const type = attr(cell, "t") ?? "n";
            const inline = kid(cell, "is");
            cells.set(
              row,
              column,
              inline
                ? textOf(inline)
                : type === "s"
                  ? (texts[Number(value)] ?? "")
                  : type === "b"
                    ? value === "1"
                      ? "TRUE"
                      : "FALSE"
                    : type === "n" && value
                      ? formatNumber(Number(value), looks[Number(attr(cell, "s") ?? 0)], from1904)
                      : value,
            );
          }
        }
        return cells.done();
      },
    };
  });
}
