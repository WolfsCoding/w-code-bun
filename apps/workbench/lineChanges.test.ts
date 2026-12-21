import { test, expect } from "bun:test";
import { lineChanges } from "./lineChanges";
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
    }
});
