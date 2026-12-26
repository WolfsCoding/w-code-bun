import { expect, test } from "bun:test";
import { listNumber, type Block } from "./blocks";
import { formatNumber } from "./numberFormat";
import { decoded, resolvePath } from "./package";
import { readRtf } from "./rtf";
import { columnName, grid } from "./sheet";

const textOf = (block: Block) =>
  block.kind === "text" ? block.runs.map((run) => run.text).join("") : block.kind;

test("list numbers count like Word", () => {
  expect([1, 26, 27, 53].map((n) => listNumber(n, "lowerLetter"))).toEqual(["a", "z", "aa", "aaa"]);
  expect([4, 9, 1994].map((n) => listNumber(n, "upperRoman"))).toEqual(["IV", "IX", "MCMXCIV"]);
  expect(listNumber(1e9, "lowerLetter")).toBe("1000000000");
});
test("numbers look like in the spreadsheet", () => {
  const us = (value: number, code: string) => formatNumber(value, code).replace(",", ".");
  expect(formatNumber(0.1 + 0.2)).toBe("0.3");
  expect(us(10.5, "0.00")).toBe("10.50");
  expect(formatNumber(0.256, "0%")).toBe("26%");
  expect(us(-3.5, '"€"0.0;("€"0.0)')).toBe("(€3.5)");
  expect(us(12345, "0.00E+00")).toBe("1.23E+04");
  expect(formatNumber(39045, "yyyy\\-mm\\-dd")).toBe("2006-11-24");
  expect(formatNumber(39045.5 + 5 / 1440, "h:mm AM/PM")).toBe("12:05 PM");
  expect(formatNumber(1.5, "[h]:mm")).toBe("36:00");
  // A date in a workbook that counts from 1904.
  expect(formatNumber(39045 - 1462, "dd/mm/yy", true)).toBe("24/11/06");
  expect(formatNumber(1, "0." + "0".repeat(500))).toMatch(/^1.0{20}$/);
});
test("a sheet stops at the size that can be shown", () => {
  expect([0, 25, 26, 701, 702].map(columnName)).toEqual(["A", "Z", "AA", "ZZ", "AAA"]);
  const sheet = grid();
  sheet.set(1, 2, "x");
  sheet.set(-1, 0, "before the first row");
  sheet.set(2 ** 31, 0, "far below");
  expect(sheet.done()).toMatchObject({ rows: [[], ["", "", "x"]], columns: 3, head: ["A", "B", "C"] });
  expect(sheet.done().note).toContain("The sheet is larger");
});
test("links stay inside of their package", () => {
  expect(resolvePath("ppt/slides/slide1.xml", "../media/a.png")).toBe("ppt/media/a.png");
  expect(resolvePath("a/b.xml", "../../../x")).toBe("x");
  expect(decoded("a%20b")).toBe("a b");
  expect(decoded("100%")).toBe("100%");
});
test("Rich Text keeps its text, marks and tables, and hides the rest", () => {
  const blocks = readRtf(
    String.raw`{\rtf1\ansi\ansicpg1252{\fonttbl{\f0 Arial;}{\f1\fcharset204 Arial;}}{\*\generator Secret;}` +
      String.raw`\outlinelevel0 Gr\'fc\'dfe\par\pard Plain {\b bold} and \u8364?5 \{x\}\par` +
      String.raw`{\f1 \'cf\'f0\'e8}{\pict 89504e47}\par\trowd\intbl A\cell B\cell\row\pard\qc End}`,
  );
  expect(blocks.map(textOf)).toEqual(["Grüße", "Plain bold and €5 {x}", "При", "table", "End"]);
  expect(blocks[0]).toMatchObject({ level: 1 });
  expect(blocks[1]).toMatchObject({ runs: [{}, { text: "bold", marks: ["strong"] }, {}] });
  expect(blocks[3]).toMatchObject({ rows: [[{}, {}]] });
  expect(blocks[4]).toMatchObject({ align: "center" });
  // OpenOffice stars the character style of a run. Hidden text stays hidden.
  const styled = readRtf(
    String.raw`{\rtf1{\stylesheet{\*\cs7\b Strong;}}Due {\b0\*\cs7 within 14 days}{\*\other no}.{\v {\b secret} too} End{\v a\v0 b}\par}`,
  );
  expect(styled.map(textOf)).toEqual(["Due within 14 days. Endb"]);
  expect(() => readRtf("hello")).toThrow("not a Rich Text file");
  // Wrong braces and code pages end in text too.
  expect(readRtf(String.raw`{\rtf1\ansicpg99999 a}}}}b`).map(textOf)).toEqual(["a", "b"]);
});
