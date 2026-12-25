// Run after build:web. The changes against another branch and the commits of a checkout, with
// their diffs. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { root, git } = project;
const write = (path: string, text: string) => Bun.write(join(root, path), text);
const search = await Bun.file(join(root, "src/search.ts")).text();
git("switch", "-c", "feature/tag-filter");
await write("src/search.ts", search.replace("limit = 10", "limit = 20"));
git("commit", "-am", "Show twenty results");
await write("src/tags.ts", "export const tags = ['work', 'home'];\n");
git("add", ".");
git("commit", "-m", "Add project tags");
git("switch", "main");
await write("CHANGELOG.md", "Only on main\n");
git("add", ".");
git("commit", "-m", "Start a changelog");
git("switch", "feature/tag-filter");
await write("README.md", "# Orbit\n\nFilter projects by tag.\n");
await write("notes.md", "Try more tags.\n");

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
  const panel = page.locator(".changes");
  const view = (name: string) => panel.getByRole("button", { name, exact: true });
  const files = (region: string) =>
    panel.getByRole("region", { name: region }).locator(".changes-file .changes-name").allInnerTexts();
  const preview = page.getByRole("region", { name: "Changes preview" });
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await page.locator('[aria-label="Source Control"], [data-tip="Source Control"]').first().click();
  await panel.getByLabel("Commit Message", { exact: true }).fill("Half a message");

  // Everything since the branches parted. What only main has does not count.
  await view("Changes").click();
  const base = panel.getByLabel("Compare with");
  await page.waitForFunction(() => document.querySelectorAll(".compare-file").length === 4);
  assert.equal(await base.getAttribute("value"), "refs/heads/main");
  assert.deepEqual((await files("Branch changes")).sort(), [
    "README.md",
    "notes.md",
    "search.ts",
    "tags.ts",
  ]);
  await panel.getByRole("button", { name: "Review All Changes" }).click();
  await preview.getByText("limit = 20").first().waitFor();
  await preview.getByText("Try more tags.").waitFor();
  await preview.getByText("Filter projects by tag.").waitFor();
  assert.equal(await preview.getByRole("button", { name: /Stage/ }).count(), 0);
  assert.equal(await preview.locator('input[type="checkbox"]').count(), 0);
  await shot("branch");
  await panel.getByRole("button", { name: "Show Changes src/search.ts" }).click();
  await preview.getByText("src/search.ts (Against main)").waitFor();
  await preview.locator('pre[data-expanded="true"]').waitFor();
  await shot("branch-file");

  // The open diff follows the files on disk.
  await write("src/search.ts", search.replace("limit = 10", "limit = 30"));
  await panel.getByLabel("Refresh").click();
  await preview.getByText("limit = 30").first().waitFor();

  await choose(base, "refs/heads/release");
  await page.waitForFunction(() => document.querySelectorAll(".compare-file").length === 4);

  await view("Commits").click();
  const commits = panel.locator(".compare-commit");
  await commits.first().waitFor();
  assert.match(
    (await commits.allInnerTexts()).join("\n"),
    /Add project tags[^]*Show twenty results[^]*Orbit/,
  );
  await commits.filter({ hasText: "Show twenty results" }).click();
  await preview.getByText("limit = 20").first().waitFor();
  assert.equal(await preview.locator(".patch-file").count(), 1);
  assert.equal(await preview.getByText("limit = 30").count(), 0);
  await shot("commit");
  await panel
    .getByRole("button", { name: "Show Changes src/search.ts" })
    .filter({ visible: true })
    .click();
  await preview.getByText(/src\/search\.ts \([0-9a-f]{7,} Show twenty results\)/).waitFor();
  await commits.last().click();
  await preview.getByText("Local project search and organization.").waitFor();
  await shot("first-commit");

  await view("Uncommitted").click();
  assert.equal(await panel.getByLabel("Commit Message", { exact: true }).inputValue(), "Half a message");
  await panel.getByRole("button", { name: "Show Changes README.md" }).filter({ visible: true }).click();
  await preview.getByRole("button", { name: "Stage Hunk" }).first().waitFor();
  await shot("uncommitted");
  assert.deepEqual(errors, []);
  console.log("Verified changes against a branch, commits and their diffs.");
} catch (error) {
  if (shots)
    await browser
      .contexts()[0]
      ?.pages()[0]
      ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
