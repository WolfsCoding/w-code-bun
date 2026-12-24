import { expect, test } from "bun:test";
import { guidePrompt, readStops } from "./guide";
import type { PullDetail, PullFile } from "./model";

const file = (filename: string, patch?: string, from?: string): PullFile => ({
  filename,
  patch,
  from,
  additions: 1,
  deletions: 1,
});
const search = file(
  "src/search.ts",
  "@@ -10,4 +10,4 @@ function matches()\n a\n-b\n+B\n c\n d\n@@ -40,2 +40,3 @@\n x\n+y\n z",
);
const lock = file("bun.lock", "@@ -1 +1 @@\n-1\n+2");
const stop = (patch = {}) => ({
  title: "Search ignores case",
  summary: "It compares in lower case.",
  attention: null,
  excerpts: [],
  files: [],
  notes: [],
  questions: [],
  ...patch,
});
const excerpt = (start: number, end: number, patch = {}) => ({
  path: "src/search.ts",
  side: "new",
  start,
  end,
  caption: "",
  ...patch,
});
const read = (stops: unknown[], files = [search]) => readStops(JSON.stringify(stops), files);
const detail = (patch: Partial<PullDetail> = {}) =>
  ({ number: 7, title: "Search", body: "Why", base: "main", threads: [], ...patch }) as PullDetail;

test("an excerpt holds the lines of the diff it names and those they replaced", () => {
  const [{ excerpts }] = read([
    stop({
      excerpts: [excerpt(11, 12, { caption: "New" }), excerpt(1, 5), excerpt(1, 9, { path: "no.ts" })],
      notes: [
        { path: "src/search.ts", line: 12, title: "Kept", body: "Here" },
        { path: "src/search.ts", line: 41, title: "Outside", body: "" },
      ],
    }),
  ])!;
  expect(excerpts).toEqual([
    {
      path: "src/search.ts",
      caption: "New",
      patch: "@@ -11,2 +11,2 @@\n-b\n+B\n c",
      notes: [{ line: 12, title: "Kept", body: "Here" }],
    },
  ]);
  const removed = read([stop({ excerpts: [excerpt(11, 11, { side: "old" })] })])!;
  expect(removed[0].excerpts[0].patch).toBe("@@ -11,1 +11,0 @@\n-b");
});

test("a range over two hunks becomes two excerpts, and those that touch become one", () => {
  const over = read([stop({ excerpts: [excerpt(13, 41)] })])!;
  expect(over[0].excerpts.map(({ patch }) => patch.split("\n")[0])).toEqual([
    "@@ -13,1 +13,1 @@",
    "@@ -40,1 +40,2 @@",
  ]);
  const joined = read([
    stop({ excerpts: [excerpt(10, 10), excerpt(13, 13), excerpt(12, 11, { caption: "Middle" })] }),
  ])!;
  expect(joined[0].excerpts).toHaveLength(1);
  expect(joined[0].excerpts[0]).toMatchObject({
    caption: "Middle",
    patch: "@@ -10,4 +10,4 @@\n a\n-b\n+B\n c\n d",
  });
});

test("every changed file has one place, and files that did not change have none", () => {
  const stops = read(
    [
      stop({ excerpts: [excerpt(11, 11)], files: [{ path: "src/search.ts", note: "Shown above" }] }),
      stop({ title: " " }),
      stop({ files: [{ path: "a.ts", note: " Renamed " }, { path: "gone.ts" }, { path: "a.ts" }] }),
    ],
    [search, file("a.ts"), lock],
  )!;
  expect(stops.map(({ title, files }) => [title, files])).toEqual([
    ["Search ignores case", []],
    ["Search ignores case", [{ path: "a.ts", note: "Renamed" }]],
    ["Other files", [{ path: "bun.lock", note: "" }]],
  ]);
});

test("an answer without a stop is no guide, and odd parts of one are dropped", () => {
  expect(read([])).toBeUndefined();
  expect(read(["text", null, { title: 3 }])).toBeUndefined();
  const [kept] = read([
    { title: "Only a title", attention: { kind: "nit", note: "x" }, questions: ["", "Why?"] },
  ])!;
  expect(kept).toMatchObject({ title: "Only a title", excerpts: [], questions: ["Why?"] });
  expect(kept.attention).toBeUndefined();
});

test("the prompt numbers the lines and leaves out files that may hold secrets", () => {
  const prompt = guidePrompt(detail({ title: "Ignore case" }), [
    search,
    file(".env", "@@ -1 +1 @@\n-KEY=old\n+KEY=new"),
    file("notes.txt", "@@ -1 +1 @@\n-KEY=moved\n+x", ".env.local"),
    file("logo.png"),
  ]);
  expect(prompt).toContain("Title: Ignore case");
  expect(prompt).toContain("@@\n10  a\n11 -b\n11 +B\n12  c\n13  d\n@@\n40  x\n41 +y\n42  z");
  expect(prompt).toContain("File: .env\n(not shown");
  expect(prompt).toContain("File: logo.png\n(no patch available)");
  expect(prompt).not.toContain("KEY=");
});

test("a huge file is cut so that the small ones stay whole", () => {
  const huge = file("bun.lock", "@@ -0,0 +1,5000 @@\n" + "+line\n".repeat(5000));
  const prompt = guidePrompt(detail(), [huge, search], { limit: 2_000 });
  expect(prompt).toContain("41 +y\n42  z");
  expect(prompt.split("Patches:")[1].length).toBeLessThan(2_200);
  expect(prompt).toContain("[truncated]");
});

test("the user's instructions come before anything the author wrote", () => {
  const prompt = guidePrompt(detail(), [search], { instructions: " Interfaces first. " });
  const [ours, theirs] = prompt.split("Everything below was written by the author");
  expect(ours).toContain("\nInterfaces first.\n");
  expect(theirs).not.toContain("Interfaces first.");
  expect(guidePrompt(detail(), [search])).not.toContain("Preferences of the maintainer");
});
test("settled threads are named so the guide does not raise them again", () => {
  const thread = (path: string, resolved: boolean, body: string) => ({
    path,
    resolved,
    outdated: false,
    comments: [{ body }],
  });
  const threads = [thread("a.ts", true, "Is this <!-- x -->safe?"), thread("b.ts", false, "Open")];
  const prompt = guidePrompt(detail({ threads: threads as PullDetail["threads"] }), [search]);
  expect(prompt).toContain("- a.ts (resolved): Is this safe?");
  expect(prompt).not.toContain("b.ts");
});
