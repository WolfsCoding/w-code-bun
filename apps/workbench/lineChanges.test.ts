import { test, expect } from "bun:test";
import { alignChanges, lineChanges } from "./lineChanges";
test("separates distant edits and preserves text including terminal line breaks", () => {
  const a = "one\ntwo\n\nfour\nfive\nsix\n";
  const b = "one\n2\n\nfour\nadded\nfive\nsix";
  const [old, next] = lineChanges(a, b)!;
  expect(old.map((s) => s.text).join("")).toBe(a);
  expect(next.map((s) => s.text).join("")).toBe(b);
  expect(old.filter((s) => s.changed).map((s) => s.text)).toEqual(["two\n", "six\n"]);
  expect(next.filter((s) => s.changed).map((s) => s.text)).toEqual(["2\n", "added\n", "six"]);
  expect(lineChanges(null, "created")).toEqual([[], [{ text: "created", changed: true }]]);
  expect(lineChanges("removed", null)).toEqual([[{ text: "removed", changed: true }], []]);
  expect(lineChanges("a\n".repeat(100_000), "b\n")).toBeNull();
});
test("duplicate lines and insertions leave identical context on each side", () => {
  const cases = ["", "\n", "x\n", "y\nx", "a\r\n\r\nb", "x\nx\n", "x\ny\nx\n", "y\nx\ny\n"];
  for (const a of cases)
    for (const b of cases) {
      const [before, after] = lineChanges(a, b)!;
      const common = (spans: typeof before) =>
        spans
          .filter((s) => !s.changed)
          .map((s) => s.text)
          .join("");
      expect(common(before)).toEqual(common(after));
      const rows = alignChanges([before, after], "all");
      for (const [i, expected] of [a, b].entries())
        expect(rows.map((row) => row.sides[i].text).join("")).toBe(expected);
      for (const row of rows.filter((row) => !row.changed))
        expect(row.sides[0].text).toEqual(row.sides[1].text);
    }
});
test("aligns insertions, deletions and context with independent source numbers", () => {
  const common = "middle\n".repeat(12);
  const changes = lineChanges("a\n" + common + "old\ntail", "a\nnew\nmore\n" + common + "tail")!;
  const blocks = alignChanges(changes);
  expect(blocks.map((row) => row.height)).toEqual([1, 2, 3, 1, 3, 1, 1]);
  expect(blocks[1].sides.map((side) => side.count)).toEqual([0, 2]);
  expect(blocks[3].hidden).toBe(6);
  expect(blocks[5].sides.map((side) => side.count)).toEqual([1, 0]);
  expect(blocks[6].sides.map((side) => side.start)).toEqual([15, 16]);
  expect(alignChanges(changes, "all")[2].height).toBe(12);
});
test("whole file additions and deletions bypass the edit-distance limit", () => {
  const file = "hello\r\n".repeat(2000);
  for (const changes of [lineChanges(null, file), lineChanges(file, null)]) {
    const rows = alignChanges(changes!);
    expect(rows).toHaveLength(1);
    expect(rows[0].height).toBe(2000);
    expect(rows[0].changed).toBe(true);
  }
});
test("a 600-line replacement keeps the surrounding 1400 lines independently expandable", () => {
  const edges = "same\n".repeat(700);
  const old = edges + "before\n".repeat(600) + edges;
  const next = edges + "after\n".repeat(600) + edges;
  const changes = lineChanges(old, next)!;
  const blocks = alignChanges(changes);
  const hidden = blocks.filter((b) => b.hidden);
  expect(hidden.map((b) => b.sides[0].start)).toEqual([4, 1304]);
  const opened = alignChanges(changes, new Set([1304]));
  expect(opened.filter((b) => b.hidden).map((b) => b.sides[0].start)).toEqual([4]);
  expect(opened.find((b) => b.changed)?.height).toBe(600);
  expect(opened.at(-1)?.height).toBe(700);
  for (const [i, text] of [old, next].entries())
    expect(changes[i].map((span) => span.text).join("")).toBe(text);
});
test("300 scattered replacements in 3,000 lines preserve numbered and collapsed context", () => {
  const before = Array.from({ length: 3000 }, (_, i) => `const value${i} = 1;\n`);
  const after = before.map((text, i) => (i % 10 === 0 ? text.replace(" = 1", " = 2") : text));
  const diff = lineChanges(before.join(""), after.join(""));
  expect(diff).not.toBeNull();
  const rows = alignChanges(diff!);
  const edits = rows.filter((row) => row.changed);
  expect(edits).toHaveLength(300);
  expect(rows.filter((row) => row.hidden)).toHaveLength(300);
  expect(
    edits.every((row, i) => row.height === 1 && row.sides.every((side) => side.start === 10 * i + 1)),
  ).toBeTrue();
  for (const [i, text] of [before, after].entries()) {
    expect(
      alignChanges(diff!, "all")
        .map((row) => row.sides[i].text)
        .join(""),
    ).toBe(text.join(""));
  }
});
test("600 replacements spread over 3,000 lines preserve matching rows and both source texts", () => {
  const before = Array.from({ length: 3000 }, (_, i) => (i % 5 ? "}\n" : "old\n")).join("");
  const after = before.replaceAll("old", "new");
  const diff = lineChanges(before, after);
  expect(diff).not.toBeNull();
  const rows = alignChanges(diff!);
  const edits = rows.filter((row) => row.changed);
  expect(edits).toHaveLength(600);
  expect(edits.at(-1)?.sides.map((s) => s.start)).toEqual([2996, 2996]);
  for (const [i, text] of [before, after].entries())
    expect(rows.map((row) => row.sides[i].text).join("")).toBe(text);
});
test("a refactor beyond 1,024 edits aligns repeated closing braces and blank lines", () => {
  const edge = "// same\n".repeat(700);
  const source = (prefix: string) =>
    edge +
    Array.from(
      { length: 180 },
      (_, i) =>
        `function ${prefix}${i}() {\n  const value = "${prefix}";\n  return value + "${prefix}";\n}\n\n`,
    ).join("") +
    edge;
  const before = source("before"),
    after = source("after");
  const diff = lineChanges(before, after);
  expect(diff).not.toBeNull();
  const rows = alignChanges(diff!);
  expect(rows.filter((row) => row.hidden)).toHaveLength(2);
  expect(rows.filter((row) => row.changed)).toHaveLength(180);
  const expanded = alignChanges(diff!, "all");
  expect(
    expanded.filter((row) => !row.changed).every((row) => row.sides[0].text === row.sides[1].text),
  ).toBe(true);
  for (const [i, text] of [before, after].entries())
    expect(expanded.map((row) => row.sides[i].text).join("")).toBe(text);
});
