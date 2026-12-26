import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { choose, draftOf } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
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
  await page.getByRole("button", { name: "Create and Open" }).click();
  // The worktree opens in this window, as the workspace of a new thread of the same project.
  const branch = (name: string) =>
    page.getByRole("banner").getByRole("button", { name: "Branch: " + name, exact: true });
  const composer = page.getByLabel("Message agent");
  const source = page
    .locator(".threadbar")
    .getByRole("button", { name: "Improve project search", exact: true });
  await branch("w/tag-filter").waitFor();
  await page.locator("dialog.worktrees").waitFor({ state: "detached" });
  assert.equal(context.pages().length, 1);
  assert.equal(await draftOf(composer), "What happens when the query is empty?");
  await page.getByText("Supervised", { exact: true }).waitFor();
  await source.waitFor();
  await page.locator('[data-tip="Manage Worktrees"]').click();
  await page.getByText("Source checkout", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: { worktree?: string; draft: string }) => t.worktree && !t.draft),
  );
  await composer.fill("");
  await saved;
  await page.reload();
  // An empty thread shows its folder and no branch.
  const folder = page.locator(".chat-context");
  await folder.getByText(/^[0-9a-f-]{12}$/).waitFor();
  assert.equal(await draftOf(composer), "");
  assert.equal(project.git("branch", "--show-current"), "main");
  // The thread it came from still works in the main checkout.
  await source.click();
  await branch("main").waitFor();
  await page.locator('[data-tip="Manage Worktrees"]').click();
  await page.getByText("From this thread", { exact: true }).waitFor();
  await screenshot("linked-worktree");
  await search.fill("activity");
  await page.getByText("feature/activity-feed", { exact: true }).waitFor();
  await search.press("Enter");
  await folder.getByText("Activity feed", { exact: true }).waitFor();
  assert.equal(context.pages().length, 1);
  assert.deepEqual(errors, []);
  console.log(
    "Verified worktree picker, keyboard navigation, branch selection, creation and opening existing checkouts as thread workspaces in one window.",
  );
});
