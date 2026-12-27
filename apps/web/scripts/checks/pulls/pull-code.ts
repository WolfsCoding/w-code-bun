// Reads the diff of a pull request in the real app: its layouts, tree, folding, single commits and
// comments on several lines. See pullPage.ts.
import assert from "node:assert/strict";
import { fakePull, sha, type FakeFile } from "@w-code/testing/fakeGithub";
import { pullPage } from "@w-code/testing/pullPage";
import { choose } from "@w-code/testing/ui";

const search: FakeFile = {
  filename: "src/search.ts",
  additions: 4,
  deletions: 3,
  patch: `@@ -10,5 +10,6 @@ function matches(project, term) {
-  return project.name.includes(term);
+  const query = term.trim().toLowerCase();
+  return project.name.toLowerCase().includes(query);
 }

 export const limit = 10;
 export const page = 1;
@@ -40,3 +41,3 @@ export function rank(project) {
   const score = project.stars;
-return score;
+  return score;
 }
@@ -60,2 +61,2 @@ export function order(projects) {
-  return projects.sort();
+  return projects.toSorted();
 }`,
};
const rows: FakeFile = {
  filename: "src/data/rows.ts",
  additions: 90,
  deletions: 0,
  patch:
    "@@ -0,0 +1,90 @@\n" +
    Array.from({ length: 90 }, (_, i) => `+export const row${i} = ${i};`).join("\n"),
};
const test: FakeFile = {
  filename: "src/search.test.ts",
  additions: 1,
  deletions: 0,
  patch: "@@ -1,1 +1,2 @@\n import { matches } from './search';\n+test('trims', () => matches());",
};
const logo: FakeFile = { filename: "assets/logo.png", additions: 0, deletions: 0 };
const pull = {
  ...fakePull(283, "Trim the term before searching", "kai"),
  files: [search, rows, test, logo],
  commits: [
    { sha: sha("d1"), message: "Add rows\n\nThey are only examples.", files: [rows] },
    { sha: sha("d2"), message: "Trim the term", files: [search, test] },
  ],
  threads: [
    {
      path: "src/search.ts",
      startLine: 10,
      startSide: "LEFT" as const,
      line: 11,
      comments: [{ author: "lena", body: "Can the caller trim it?", minutes: 60 }],
    },
  ],
};
const long = {
  ...fakePull(284, "Regenerate the tables", "kai"),
  files: Array.from({ length: 12 }, (_, i) => ({ ...rows, filename: `src/data/table${i}.ts` })),
};

await pullPage([pull, long], async ({ page, detail, open, tab, last, button, shot }) => {
  const files = detail.locator(".pr-files");
  const tool = (name: string) => files.getByRole("button", { name, exact: true });
  const article = (path: string) => files.getByRole("article", { name: path, exact: true });
  const paths = () => files.locator("article").evaluateAll((all) => all.map((a) => a.ariaLabel));
  await open(283);
  await tab("Code");
  await tool("Expand all files").click();
  const code = article("src/search.ts");
  await code.locator(".we-keyword").first().waitFor();
  await code.getByRole("region", { name: "Conversation on src/search.ts:10-11" }).waitFor();
  await article("assets/logo.png").getByText("Patch unavailable. Open GitHub").waitFor();

  // Only line 42 changes its indentation, so its section is hidden until asked for.
  assert.equal(await code.getByText("return score;").count(), 0);
  await tool("Hide whitespace changes").click();
  await code.getByText("return score;").first().waitFor();
  await tool("Hide whitespace changes").click();
  await code.getByText("return score;").first().waitFor({ state: "detached" });

  await tool("Split diff view").click();
  await code.locator(".patch-code.split").waitFor();
  await tool("Wrap split lines").waitFor();
  await shot("split");
  await tool("Stacked diff view").click();
  await code.locator(".patch-code:not(.split)").waitFor();

  await tool("Collapse all files").click();
  assert.equal(await files.locator(".patch-code").count(), 0);
  await tool("Expand all files").click();
  await code.locator(".patch-code").waitFor();
  await tool("Hide test files").click();
  assert.deepEqual(await paths(), ["src/search.ts", "src/data/rows.ts", "assets/logo.png"]);

  // A click in the tree brings the file to the top, under the buttons.
  await tool("File tree").click();
  const row = (path: string) => files.locator(`.diff-tree [data-item-path="${path}"]`);
  await row("src/data/rows.ts").waitFor();
  assert.equal(await row("src/search.test.ts").count(), 0);
  await shot("tree");
  await row("src/data/rows.ts").click();
  await page.waitForFunction(() => {
    const file = document.querySelector('[data-path="src/data/rows.ts"]')!;
    const bar = document.querySelector(".pr-files .patch-title")!;
    return Math.abs(file.getBoundingClientRect().top - bar.getBoundingClientRect().bottom) < 2;
  });
  await shot("scrolled");
  await row("src/search.ts").click();

  // Shift extends a comment over several lines, but not into another section.
  const number = (line: number) =>
    code.locator(`.patch-row[data-modified-line="${line}"] [data-number="${line}"]`).last();
  const field = (name: string) => code.getByRole("textbox", { name, exact: true });
  await code.getByRole("button", { name: "Comment on line 11", exact: true }).click();
  await field("Comment on line 11").fill("Say why these exist.");
  await number(14).click({ modifiers: ["Shift"] });
  assert.equal(await field("Comment on lines 11-14").inputValue(), "Say why these exist.");
  await shot("lines");
  await number(61).click({ modifiers: ["Shift"] });
  await code.getByRole("alert").getByText("A comment covers lines of one section").waitFor();
  await number(14).click({ modifiers: ["Shift"] });
  await tool("Add to review").click();
  await code.getByRole("region", { name: "Pending comment on src/search.ts:11-14" }).waitFor();

  // A single commit has other line numbers, so it is only for reading.
  const commits = files.getByRole("combobox", { name: "Commits to show" });
  await commits.click();
  await shot("commits");
  await page.keyboard.press("Escape");
  await choose(commits, sha("d1"));
  await article("src/search.ts").waitFor({ state: "detached" });
  await article("src/data/rows.ts").getByText("row0").waitFor();
  assert.deepEqual(await paths(), ["src/data/rows.ts"]);
  await files.getByText("Comments are written on the whole change.").waitFor();
  assert.equal(await files.getByRole("button", { name: /^Comment on/ }).count(), 0);
  assert.equal(await files.getByRole("checkbox").count(), 0);
  await shot("commit");
  await choose(commits, "all");
  await code.getByRole("region", { name: "Pending comment on src/search.ts:11-14" }).waitFor();

  await button("Review · 1").click();
  const dialog = page.getByRole("dialog", { name: "Review #283" });
  await dialog.getByText("src/search.ts:11-14").waitFor();
  await dialog.getByRole("button", { name: "Submit review" }).click();
  await dialog.waitFor({ state: "detached" });
  assert.deepEqual(last()?.input.threads, [
    {
      path: "src/search.ts",
      line: 14,
      side: "RIGHT",
      startLine: 11,
      startSide: "RIGHT",
      body: "Say why these exist.",
    },
  ]);
  await code.getByRole("region", { name: "Conversation on src/search.ts:11-14" }).waitFor();

  // Of many files only those in view are rendered, and one further down once it is asked for.
  await open(284);
  await tab("Code");
  await tool("Expand all files").click();
  await article("src/data/table0.ts").getByText("row0").waitFor();
  assert.ok((await files.locator(".patch-code").count()) < 5);
  await row("src/data/table11.ts").click();
  await article("src/data/table11.ts").getByText("row0").waitFor();
  assert.ok((await files.locator(".patch-code").count()) < 10);
  await open(283);
  await tab("Code");
  await tool("Expand all files").click();

  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await shot("light");
  await page.setViewportSize({ width: 560, height: 800 });
  await shot("narrow");
});
console.log("Verified layouts, tree, folding, single commits and comments on several lines.");
