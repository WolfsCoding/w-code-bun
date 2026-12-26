import { expect, test } from "bun:test";
import { maxColumns, maxRows, parseTable, separatorOf } from "./csv";

const rows = (text: string, separator = ",") => parseTable(text, separator).rows;

test("quotes hold separators, line breaks and quotes", () => {
  expect(rows('\ufeffname,note\r\nAda,"a, ""b""\nc"\n"",x"y"\n')).toEqual([
    ["name", "note"],
    ["Ada", 'a, "b"\nc'],
    ["", 'x"y"'],
  ]);
  expect(rows("a\tb\t\n", "\t")).toEqual([["a", "b", ""]]);
  expect(rows("a,")).toEqual([["a", ""]]);
  expect(rows("")).toEqual([]);
  expect(rows("a\n\nb")).toEqual([["a"], [""], ["b"]]);
});
test("a quote that is never closed keeps the rows after it", () => {
  expect(rows('a,"b\nc,d')).toEqual([
    ["a", '"b'],
    ["c", "d"],
  ]);
});
test("large and hostile files are cut and read quickly", () => {
  const started = performance.now();
  expect(parseTable("a,b\n".repeat(maxRows + 5), ",")).toMatchObject({ columns: 2, cut: true });
  expect(parseTable(",".repeat(5_000_000), ",")).toMatchObject({ columns: maxColumns, cut: true });
  parseTable('"\n'.repeat(1_000_000), ",");
  parseTable('"a",'.repeat(1_000_000) + '"', ",");
  parseTable('""'.repeat(2_000_000), ",");
  expect(performance.now() - started).toBeLessThan(3000);
});
test("the separator comes from the name or the first line", () => {
  expect(separatorOf("a,b;c", "x.tsv")).toBe("\t");
  expect(separatorOf('"a,b,c";d;e\n1,2,3,4,5', "x.csv")).toBe(";");
  expect(separatorOf("a\tb", "x.csv")).toBe("\t");
  expect(separatorOf("one", "x.csv")).toBe(",");
  expect(separatorOf("\n\na;b", "x.csv")).toBe(";");
  for (const first of ["sep=;", "\ufeffSEP=;\r", '"sep=;"']) {
    const text = first + "\na,b;c\n";
    expect(separatorOf(text, "x.csv")).toBe(";");
    expect(rows(text, ";")).toEqual([["a,b", "c"]]);
  }
});
