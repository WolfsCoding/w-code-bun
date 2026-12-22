import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startWebWorkbench } from "../packages/host/webWorkbench";
import { choose } from "./ui";
import { worktreeFixture } from "./worktreeFixture";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const host = startWebWorkbench({ ...project, assets: resolve("dist") });
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1550, height: 824 } });
  await Bun.write(join(project.profile, "Activity feed", "notes.md"), "Local design notes");
  context.setDefaultTimeout(7500);
  const errors: string[] = [];
  context.on("page", (p) => p.on("pageerror", (e) => errors.push(e.message)));
  const page = await context.newPage();
  const screenshot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await page.locator('[data-tip="Manage Worktrees"]').waitFor();
  await page.getByLabel("Message agent").focus();
  await page.keyboard.press("Control+Shift+l");
  const search = page.getByRole("combobox", { name: "Search worktrees" });
  await page.getByText("feature/activity-feed", { exact: true }).waitFor();
  for (const [branch, status] of [
    ["main", "Clean"],
    ["activity-feed", "Modified"],
    ["search-index", "Locked"],
  ]) {
    await page
      .locator(".wt-tree")
      .filter({ hasText: branch })
      .getByText(status, { exact: true })
      .waitFor();
  }
  await page.evaluate(() => document.fonts.ready);
  await screenshot("worktrees");
  await search.fill("activity");
  assert.equal(await page.locator(".wt-tree").count(), 1);
  await search.press("ArrowDown");
  await search.press("Enter");
  await choose(page.getByLabel("Base branch"), "release");
  await page.getByLabel("New branch", { exact: true }).fill("w/tag-filter");
  const copy = page.getByLabel("Copy this request to a local draft");
  assert.equal(await copy.isChecked(), false);
  await copy.check();
  await screenshot("create-worktree");
  await page.keyboard.press("Escape");
  await search.waitFor();
  await page.keyboard.press("Escape");
  await page.locator("dialog.worktrees").waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+p");
  await page.getByText("Manage Worktrees", { exact: false }).first().click();
  await page.locator(".wt-new").click();
  assert.equal(await copy.isChecked(), false);
  await copy.check();
  await page.getByLabel("Refresh worktrees").click();
  await page.locator(".wt-context input:enabled:not(:checked)").waitFor();
  await copy.check();
  await choose(page.getByLabel("Base branch"), "release");
  await page.getByLabel("New branch", { exact: true }).fill("w/tag-filter");
  const [fresh] = await Promise.all([
    context.waitForEvent("page"),
    page.getByRole("button", { name: "Create and Open" }).click(),
  ]);
  await fresh.locator("footer").getByText("w/tag-filter", { exact: true }).waitFor();
  assert.equal(await fresh.evaluate(() => window.opener), null);
  assert.notEqual(new URL(page.url()).origin, new URL(fresh.url()).origin);
  assert.equal(await fresh.getByText("Improve project search", { exact: true }).count(), 0);
  assert.equal(
    await fresh.getByLabel("Message agent").inputValue(),
    "What happens when the query is empty?",
  );
  await fresh.getByText("Supervised", { exact: true }).waitFor();
  await fresh.locator('[data-tip="Manage Worktrees"]').click();
  await fresh.getByText("Source checkout", { exact: true }).waitFor();
  await fresh.keyboard.press("Escape");
  await fresh.getByLabel("Message agent").fill("");
  await fresh.waitForResponse((response) => response.url().endsWith("/api/persist"));
  await fresh.reload();
  assert.equal(await fresh.getByLabel("Message agent").inputValue(), "");
  assert.equal(project.git("branch", "--show-current"), "main");
  await page.locator('[data-tip="Manage Worktrees"]').click();
  await page.getByText("From this thread", { exact: true }).waitFor();
  await screenshot("linked-worktree");
  await search.fill("activity");
  await page.getByText("feature/activity-feed", { exact: true }).waitFor();
  const [existing] = await Promise.all([context.waitForEvent("page"), search.press("Enter")]);
  await existing.locator("footer").getByText("feature/activity-feed · 1", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log(
    "Verified worktree picker, keyboard navigation, branch selection, creation and opening existing checkouts in isolated browser tabs.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
