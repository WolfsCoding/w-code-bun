import { expect, test } from "bun:test";
import { patchCode, withContext } from "./code";
import { parsePatch } from "./patch";
import { wrapLine } from "./wrap";

test("full context preserves Git coordinates and attaches each hunk control to its first changed line", () => {
  const patch = "@@ -2,2 +2,3 @@\n two\n+extra\n three\n@@ -6,2 +7,2 @@\n-old\n+new\n seven\n";
  const { rows } = parsePatch(patch, false);
  const disk = "one\r\ntwo\r\nextra\r\nthree\r\nfour\r\nfive\r\nnew\r\nseven\r\n";
  const context = withContext(rows, disk)!;
  expect(context.filter((row) => row.left?.change).map((row) => row.left)).toEqual(
    rows.filter((row) => row.left?.change).map((row) => row.left),
  );
  expect(context.filter((row) => row.hunkIndex !== undefined).map((row) => row.left?.text)).toEqual([
    "extra",
    "old",
  ]);
  expect(context[5].left).toEqual({ sign: " ", text: "five", old: 5, next: 6 });
  expect(context.at(-1)?.left).toEqual({ sign: " ", text: "", old: 8, next: 9 });
  expect(withContext(rows, disk.replace("new", "stale"))).toBeUndefined();
  expect(withContext(rows, disk.replace("three", "changed context"))).toBeUndefined();
  expect(withContext(rows, disk + "x\n".repeat(500))).toBeUndefined();
  expect(withContext(rows, disk + "x".repeat(80000))).toBeUndefined();
});

test("split context validates the modified side and keeps each action on its original pair", () => {
  const patch =
    "@@ -2,2 +2,3 @@\n two\n+extra\n three\n@@ -5,2 +6 @@\n-gone\n six\n@@ -8 +8 @@\n-old\n+new\n";
  const { rows } = parsePatch(patch, true);
  const disk = "one\ntwo\nextra\nthree\nfour\nsix\nseven\nnew\n";
  const context = withContext(rows, disk, true)!;
  expect(
    context
      .filter((row) => row.hunkIndex !== undefined)
      .map(({ left, right, hunkIndex }) => [left?.text, right?.text, hunkIndex]),
  ).toEqual([
    [undefined, "extra", 0],
    ["gone", undefined, 1],
    ["old", "new", 2],
  ]);
  expect(context[4].left).toEqual({ sign: " ", text: "four", old: 4, next: 5 });
  expect(context[4].left).toEqual(context[4].right);
  expect(context[4].left).not.toBe(context[4].right);
  expect(context[8].right?.change).toEqual({ hunk: 2, index: 1 });
  expect(withContext(rows, disk.replace("new", "stale"), true)).toBeUndefined();
  expect(withContext(rows, disk.replace("six", "stale"), true)).toBeUndefined();
});

test("stacked syntax keeps each side independent, preserves token text, and restarts at gaps", () => {
  const patch =
    "@@ -1,2 +1,2 @@\n-/* old\n+const value = 20;\n return value;\n@@ -22 +22 @@\n-const x = 'old word';\n\\ No newline at end of file\n+const x = 'new word';\n\\ No newline at end of file\n";
  const { rows } = parsePatch(patch, false);
  const code = patchCode(rows, "demo.ts", false);
  for (const [line, runs] of code) expect(runs.map((r) => r.text).join("")).toBe(line.text);
  const tokens = [...code.values()];
  expect(tokens.map((runs) => runs[0].kind)).toEqual([
    "comment",
    "keyword",
    "flow",
    "keyword",
    "keyword",
  ]);
  expect(tokens[3].filter((r) => r.changed)).toEqual([{ text: "old", changed: true, kind: "string" }]);
  expect(tokens[4].filter((r) => r.changed)).toEqual([{ text: "new", changed: true, kind: "string" }]);
  expect([...patchCode(rows, "demo.txt", false).values()].flat().every((r) => !r.kind)).toBe(true);
});

test("split code colors both sides independently, including shared context and unpaired lines", () => {
  const { rows } = parsePatch(
    "@@ -1,3 +1,4 @@\n-/* old\n+const count = 20;\n+const more = 30;\n return count;\n-*/\n+end();\n@@ -12 +13 @@\n-const x = 10;\n+const x = 20;\n",
    true,
  );
  const code = patchCode(rows, "demo.ts", true);
  const tokens = (row: number, side: "left" | "right") => code.get(rows[row][side]!)!;
  expect(tokens(1, "left")[0].kind).toBe("comment");
  expect(tokens(1, "right")[0].kind).toBe("keyword");
  expect(rows[2].left).toBeUndefined();
  expect(tokens(2, "right").find((t) => t.kind === "numeric")?.text).toBe("30");
  expect(tokens(3, "left")[0].kind).toBe("comment");
  expect(tokens(3, "right")[0].kind).toBe("flow");
  expect(tokens(6, "left").filter((r) => r.changed)).toEqual([
    { text: "10", kind: "numeric", changed: true },
  ]);
  expect(tokens(6, "right").filter((r) => r.changed)).toEqual([
    { text: "20", kind: "numeric", changed: true },
  ]);
  expect(rows[6].right?.change).toEqual({ hunk: 1, index: 1 });
});

test("whole-line decorations follow one-sided blocks, including blank lines, in either layout", () => {
  const patch =
    "@@ -1,6 +1,7 @@\n-  if (x)\n-\n   return x;\n+\n+  extra();\n keep\n-old\n+new\n+more\n end\n" +
    "@@ -20 +21 @@\n-gone\n\\ No newline at end of file\n+back\n\\ No newline at end of file\n";
  for (const split of [false, true]) {
    const { rows } = parsePatch(patch, split);
    const code = patchCode(rows, "demo.ts", split);
    const changed = rows.flatMap(({ left, right }) => [left, right]).filter((line) => line?.change);
    expect(changed.filter((line) => line?.whole).map((line) => line?.text)).toEqual([
      "  if (x)",
      "",
      "",
      "  extra();",
    ]);
    expect(changed.filter((line) => line?.whole).map((line) => line?.change?.index)).toEqual([
      0, 1, 2, 3,
    ]);
    const deletion = code.get(changed[0]!)!;
    expect(
      deletion
        .filter((run) => run.changed)
        .map((run) => run.text)
        .join(""),
    ).toBe(split ? "" : "if (x)");
  }
});

test("monospace wrapping respects punctuation runs, spaces, tabs and forced breaks", () => {
  expect(wrapLine("item...field", 8).breaks).toEqual([7]);
  expect(wrapLine("call(a,  next)", 10).breaks).toEqual([9]);
  expect(wrapLine("array[([key])]", 9).breaks[0]).toBe(5);
  expect(wrapLine("name+suffix", 8).breaks).toEqual([4]);
  expect(wrapLine("foo-bar-baz", 7).breaks).toEqual([7]);
  expect(wrapLine(" \tx.yyyyyy", 8, 2)).toEqual({ indent: 2, breaks: [4] });
  expect(wrapLine("  // " + "x".repeat(130), 70)).toEqual({ indent: 2, breaks: [5, 73] });
  expect(wrapLine("abc🍎def", 4).breaks).toEqual([3, 7]);
  expect(wrapLine("abc漢字de", 6).breaks).toEqual([4]);
});

test("a removed line gets an empty mark where text was added, in split only", () => {
  const patch = "@@ -1,3 +1,3 @@\n keep\n-    const item045 = 45;\n+    const item045 = 450;\n keep\n";
  const marks = (split: boolean) => {
    const { rows } = parsePatch(patch, split);
    const code = patchCode(rows, "a.ts", split, true);
    return [rows[2].left, split ? rows[2].right : rows[3].left].map((line) =>
      code
        .get(line!)!
        .filter((run) => run.changed)
        .map((run) => run.text),
    );
  };
  expect(marks(true)).toEqual([[""], ["0"]]);
  expect(marks(false)).toEqual([[], ["0"]]);
});

test("inline changes leave out edge whitespace only while trim whitespace is ignored", () => {
  const { rows } = parsePatch("@@ -1,2 +1,2 @@\n-  run();\n-one  \n+\tgo();\n+ one\n", false);
  const marked = (ignoreTrim: boolean) => {
    const code = patchCode(rows, "a.txt", false, ignoreTrim);
    return rows.slice(1).map(({ left }) =>
      (code.get(left!) ?? [])
        .filter((run) => run.changed)
        .map((run) => run.text)
        .join("|"),
    );
  };
  expect(marked(true)).toEqual(["run", "", "go", ""]);
  // The added line ends with an empty mark where the removed one had spaces.
  expect(marked(false)).toEqual(["  run", "  ", "\tgo", " |"]);
});

test("a patch with many rewritten sections keeps marks in short edits and bounds the long ones", () => {
  const word = (i: number, part: number) => ((i * 2654435761 + part * 40503) >>> 0).toString(36);
  const lines = (section: number, sign: string, part: number) =>
    Array.from({ length: 45 }, (_, i) => {
      const at = section * 1000 + i;
      return `${sign}${word(at, part)} = ${word(at, part + 1)}(${word(at, part + 2)});\n`;
    }).join("");
  const sections = Array.from(
    { length: 30 },
    (_, i) => `@@ -${i * 100 + 1},45 +${i * 100 + 1},45 @@\n${lines(i, "-", 1)}${lines(i, "+", 4)}`,
  );
  const patch = sections.join("") + "@@ -9000 +9000 @@\n-limit = 10;\n+limit = 20;\n";
  const { rows } = parsePatch(patch, false);
  const code = patchCode(rows, "a.txt", false);
  const marked = (row?: (typeof rows)[number]) =>
    code
      .get(row!.left!)
      ?.filter((run) => run.changed)
      .map((run) => run.text);
  const added = rows.filter((row) => row.left?.sign === "+");
  expect(marked(added.at(-1))).toEqual(["20"]);
  expect(marked(added.at(-2))).toEqual([added.at(-2)!.left!.text]);
});
