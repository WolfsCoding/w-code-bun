import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm, symlink } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const host = startHost({ ...project, assets: repoPath("dist"), terminal: true });
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1550, height: 860 } });
  context.setDefaultTimeout(7500);
  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  const screenshot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const branch = (name: string) => page.getByRole("button", { name: "Branch: " + name, exact: true });
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const manage = page.locator('[data-tip="Manage Worktrees"]');
  const dialog = page.locator("dialog.worktrees");
  const composer = page.getByLabel("Message agent");
  async function create(name: string) {
    await manage.click();
    await page.locator(".wt-new").click();
    await choose(page.getByLabel("Base branch"), "release");
    await page.getByLabel("New branch", { exact: true }).fill(name);
    await button("Create and Open").click();
    await dialog.waitFor({ state: "detached" });
    // A thread nothing was typed into is not listed and would be left behind.
    const saved = page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") &&
        !!response
          .request()
          .postData()
          ?.includes("Work on " + name),
    );
    await composer.fill("Work on " + name);
    await saved;
    await branch(name).waitFor();
    const row = project.git("worktree", "list").split("\n");
    return realpath(row.find((line) => line.endsWith(`[${name}]`))!.split(/\s{2,}|\s[0-9a-f]{7,} /)[0]);
  }
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  const dirty = await create("w/tag-filter");
  await manage.waitFor();
  const clean = await create("w/empty-search");
  const other = await create("w/sorting");

  const outside = join(project.profile, "package store");
  await Bun.write(join(outside, "index.js"), "shared");
  await Bun.write(join(root(), ".git", "info", "exclude"), "node_modules/\n.env\n");
  function root() {
    return project.root;
  }
  await Bun.write(join(dirty, "README.md"), "# Orbit\n\nFilter by tag.\n");
  await Bun.write(join(dirty, "src", "tags.ts"), "export const tags = [];\n");
  await Bun.write(join(dirty, ".env"), "KEY=1");
  await Bun.write(join(dirty, "node_modules", "left-pad", "index.js"), "module.exports = 1;\n");
  await symlink(outside, join(dirty, "node_modules", "store"), "junction");
  project.git("-C", dirty, "commit", "--allow-empty", "-m", "Start the tag filter");

  // The worktree of the open thread, with everything it would lose.

  await manage.click();
  await dialog.getByText("w/tag-filter", { exact: true }).waitFor();
  assert.equal(await dialog.getByRole("button", { name: /^Remove worktree / }).count(), 3);
  await screenshot("worktrees");
  await button("Remove worktree w/tag-filter").click();
  const losses = dialog.locator(".wt-losses");
  await losses.getByText("Uncommitted changes (1)").waitFor();
  assert.match(await losses.innerText(), /src\/tags\.ts/);
  assert.match(await losses.innerText(), /\.env/);
  assert.match(await losses.innerText(), /node_modules\/\s+2 files/);
  assert.doesNotMatch(await losses.innerText(), /Start the tag filter/);
  await screenshot("review");
  await dialog.getByLabel("Also delete the branch").check();
  await losses.getByText("Start the tag filter").waitFor();
  await screenshot("review-branch");
  // Something changes between the review and the click.
  await Bun.write(join(dirty, "late.md"), "late");
  await button("Delete and Remove").click();
  await dialog.getByRole("alert").getByText("has changed since you reviewed it").waitFor();
  await losses.getByText("late.md").waitFor();
  assert.ok(existsSync(join(dirty, "late.md")));
  await screenshot("changed-since-review");
  await button("Cancel").click();

  await button("Clean up worktrees").click();
  await dialog.getByText("Nothing to lose").first().waitFor();
  assert.ok(await dialog.getByLabel("Remove w/tag-filter").isDisabled());
  await dialog.getByLabel("Remove w/empty-search").check();
  await screenshot("clean-up");
  await dialog.locator("button.wt-danger").click();
  await dialog.getByText("w/tag-filter", { exact: true }).waitFor();
  await dialog.getByText("w/empty-search", { exact: true }).waitFor({ state: "detached" });
  assert.ok(!existsSync(clean));
  assert.ok(existsSync(dirty) && existsSync(other));
  await button("Remove worktree w/tag-filter").click();
  await losses.getByText("late.md").waitFor();
  await button("Delete and Remove").click();
  await dialog.getByText("w/tag-filter", { exact: true }).waitFor({ state: "detached" });
  assert.ok(!existsSync(dirty));
  assert.equal(await Bun.file(join(outside, "index.js")).text(), "shared");
  assert.match(project.git("branch", "--list", "w/tag-filter"), /w\/tag-filter/);
  await page.keyboard.press("Escape");

  // The thread stays, and brings its worktree back.
  // The newest thread comes first, and this is the one before it.
  await page.locator(".threadbar").getByText("New thread", { exact: true }).nth(1).click();
  await page.getByText("The worktree of this thread was removed.").waitFor();
  await screenshot("removed-thread");
  await button("Restore worktree").click();
  await branch("w/empty-search").waitFor();
  assert.ok(existsSync(join(clean, "README.md")));
  await page.getByText("The worktree of this thread was removed.").waitFor({ state: "detached" });

  await page.keyboard.press("Control+,");
  await page.getByRole("button", { name: "Worktrees", exact: true }).last().click();
  const automatic = page.getByRole("switch", { name: "Remove old worktrees automatically" });
  assert.equal(await automatic.getAttribute("aria-checked"), "false");
  await automatic.click();
  await button("Clean up now").click();
  await page.getByText("0 removed, 2 kept").waitFor();
  await screenshot("settings");
  assert.ok(existsSync(clean) && existsSync(other));
  assert.deepEqual(errors, []);
  console.log(
    "Verified reviewing, refusing a stale review, removing, cleaning up and restoring worktrees, and that nothing behind a junction is touched.",
  );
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
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
