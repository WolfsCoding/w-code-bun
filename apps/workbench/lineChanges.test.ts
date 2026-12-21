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
  expect(lineChanges("a\n".repeat(513), "b\n".repeat(513))).toBeNull();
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
      const rows = alignChanges([before, after], true);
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
  expect(alignChanges(changes, true)[2].height).toBe(12);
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
