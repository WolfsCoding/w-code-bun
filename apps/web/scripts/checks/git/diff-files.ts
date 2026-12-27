// Run after build:web. A diff of many files: its tree, folding, hidden test files and hidden
// whitespace changes. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { root, git } = project;
const write = (path: string, text: string) => Bun.write(join(root, path), text);
const lines = (name: string, count = 60) =>
  Array.from({ length: count }, (_, i) => `export const ${name}${i} = ${i};\n`).join("");
await write("src/list/rows.ts", lines("row"));
await write("src/list/sort.ts", lines("sort"));
await write("src/spacing.ts", lines("space"));
git("add", ".");
git("commit", "-m", "Add lists");
await write("src/list/rows.ts", lines("item"));
await write("src/list/sort.ts", lines("order"));
await write("src/list/sort.test.ts", lines("check", 5));
await write("tests/rows.ts", lines("rows", 5));
// Line 3 only changes its indentation. Line 40 is a real change.
await write(
  "src/spacing.ts",
  lines("space")
    .replace("export const space2 ", "  export const space2 ")
    .replace("space39 = 39", "space39 = 390"),
);
await write("src/zoom.ts", lines("zoom", 4));

const host = startHost({ ...project, assets: repoPath("dist") });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 860 } });
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const preview = page.getByRole("region", { name: "Changes preview" });
  const button = (name: string) => preview.getByRole("button", { name, exact: true });
  const article = (path: string) => preview.getByRole("article", { name: path, exact: true });
  const paths = () =>
    preview.locator("article").evaluateAll((all) => all.map((a) => (a as HTMLElement).dataset.path));
  const row = (path: string) => preview.locator(`.diff-tree [data-item-path="${path}"]`);
  const openAll = async () => {
    await page.locator('[aria-label="Source Control"], [data-tip="Source Control"]').first().click();
    await page.getByRole("button", { name: "Git Actions" }).click();
    await page.getByText("Review Unstaged Changes", { exact: true }).click();
    await button("Expand all files").click();
    await article("src/list/rows.ts").getByText("item0").waitFor();
  };
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await openAll();
  assert.equal((await paths()).length, 6);

  // Whitespace. A hunk that hides a change cannot be staged by accident.
  const spacing = article("src/spacing.ts");
  await spacing.scrollIntoViewIfNeeded();
  await spacing.getByText("space39 = 390").waitFor();
  assert.equal(await spacing.locator(".patch-hunk").count(), 1);
  await button("Hide whitespace changes").click();
  await spacing.getByText("space2 = 2").first().waitFor();
  assert.equal(await spacing.locator(".patch-hunk").count(), 2);
  await button("Hide whitespace changes").click();
  await spacing.locator(".patch-hunk").nth(1).waitFor({ state: "detached" });

  // The tree brings a file into view, also one that is folded.
  await button("File tree").click();
  await row("src/list/sort.ts").waitFor();
  await article("src/spacing.ts").locator("[aria-expanded]").first().click();
  await row("src/spacing.ts").click();
  await spacing.getByText("space39 = 390").waitFor();
  const top = (path: string) => article(path).evaluate((node) => node.getBoundingClientRect().top);
  await row("src/list/sort.ts").click();
  await article("src/list/sort.ts").getByText("order0").waitFor();
  const list = await preview.locator(".diff-list").evaluate((n) => n.getBoundingClientRect().top);
  assert.ok(Math.abs((await top("src/list/sort.ts")) - list) < 3, "The picked file is at the top");
  await shot("tree");

  // Hidden test files leave the list and the tree, and keep how they were folded.
  await article("tests/rows.ts").locator("[aria-expanded]").first().click();
  await button("Hide test files").click();
  assert.deepEqual(await paths(), [
    "src/list/rows.ts",
    "src/list/sort.ts",
    "src/spacing.ts",
    "src/zoom.ts",
  ]);
  await row("src/list/sort.test.ts").waitFor({ state: "detached" });
  await button("Collapse all files").click();
  assert.equal(await preview.locator('article [aria-expanded="true"]').count(), 0);
  await shot("folded");
  await button("Hide test files").click();
  const unfolded = () =>
    preview
      .locator("article", { has: page.locator('[aria-expanded="true"]') })
      .evaluateAll((all) => all.map((a) => (a as HTMLElement).dataset.path));
  assert.deepEqual(await unfolded(), ["src/list/sort.test.ts"]);
  await button("Collapse all files").click();
  await button("Expand all files").click();
  assert.equal((await unfolded()).length, 6);

  // The tree and the filter stay chosen. A narrow pane puts the tree on top.
  await button("Hide test files").click();
  await page.reload();
  await page.locator(".we-input").first().waitFor();
  await openAll();
  await row("src/zoom.ts").waitFor();
  assert.equal((await paths()).length, 4);
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await shot("light");
  await page.setViewportSize({ width: 560, height: 800 });
  const [tree, body] = await Promise.all(
    [".diff-tree", ".diff-list"].map((name) => preview.locator(name).boundingBox()),
  );
  assert.ok(tree!.y + tree!.height <= body!.y + 1);
  await shot("narrow");
  assert.deepEqual(errors, []);
  console.log("Verified the file tree, folding, hidden tests and hidden whitespace of a diff.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
}
