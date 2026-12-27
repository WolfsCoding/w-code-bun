// Run after build:web. Uses a disposable profile with no provider calls.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const host = startHost({ ...project, assets: repoPath("dist"), run: async () => {} });
const browser = await chromium.launch();
const page = await browser.newPage({ viewport: { width: 1440, height: 980 }, reducedMotion: "reduce" });
try {
  page.setDefaultTimeout(15000);
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const control = (name: string) => dialog.getByLabel(name, { exact: true });
  const button = (name: string) => dialog.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  async function open() {
    await page.getByRole("textbox", { name: "Message agent" }).waitFor();
    await page.keyboard.press("Control+,");
    await button("Worktrees").click();
  }
  await page.goto(host.url);
  await open();
  assert.equal(await button("Advanced").count(), 2);
  assert.equal(
    await control("Start new worktrees from remote by default").getAttribute("aria-checked"),
    "true",
  );
  assert.equal(await control("Branch prefix").inputValue(), "w");
  await shot("worktrees");
  const folder = control("Worktree location");
  await folder.fill('"' + project.profile + '"');
  await folder.press("Enter");
  assert.equal(await folder.inputValue(), project.profile);
  await dialog.locator("#pref-worktreeFolder h3 button").click();
  await button("Advanced").first().click();
  await choose(control("Worktree submodules"), "top-level");
  const naming = control("Worktree branch naming");
  await choose(naming, "semantic");
  await dialog.getByText(/The model chooses a prefix/).waitFor();
  await choose(naming, "custom");
  const instructions = control("Branch naming instructions");
  await instructions.fill("  Start with feature/  ");
  await instructions.press("Tab");
  assert.equal(await instructions.inputValue(), "Start with feature/");
  const inactive = control("Delete inactive worktrees");
  const days = control("Delete inactive worktrees in days");
  await inactive.click();
  assert.equal(await days.inputValue(), "8");
  await days.press("Escape");
  assert.equal(await days.count(), 0);
  await inactive.click();
  await days.fill("900");
  await days.press("Enter");
  await days.fill("1200");
  await inactive.click();
  assert.equal(await days.count(), 0);
  await inactive.click();
  await button("Increase Delete inactive worktrees").click();
  await days.press("Enter");
  assert.equal(await days.inputValue(), "9");
  const search = dialog.locator(".pref-search input");
  await search.fill("keep worktrees");
  await search.press("Enter");
  const keep = control("Keep worktrees with local changes");
  await keep.waitFor();
  await search.fill("");
  await choose(keep, "tracked-changes");
  await dialog.getByText(/Deletes untracked and ignored/).waitFor();
  await control("Delete settled worktrees").click();
  const settled = control("Delete settled worktrees in days");
  await settled.fill("0");
  await settled.press("Enter");
  await shot("worktrees-advanced");
  await choose(control("Project scope"), project.root);
  assert.equal(await folder.count(), 0);
  assert.equal(await inactive.count(), 0);
  await choose(control("Automatic worktree cleanup"), "custom");
  assert.equal(await days.inputValue(), "9");
  await control("Delete merged worktrees").click();
  await shot("worktrees-project");
  await button("Close").click();
  await page.reload();
  await open();
  assert.equal(await instructions.inputValue(), "Start with feature/");
  await button("Advanced").last().click();
  assert.equal(await settled.inputValue(), "0");
  assert.equal(await control("Delete merged worktrees").getAttribute("aria-checked"), "false");
  await choose(control("Project scope"), project.root);
  assert.equal(await control("Delete merged worktrees").getAttribute("aria-checked"), "true");
  await choose(control("Automatic worktree cleanup"), "inherit");
  assert.equal(await inactive.count(), 0);
  await page.setViewportSize({ width: 620, height: 800 });
  await shot("worktrees-narrow");
  assert.deepEqual(errors, []);
  console.log("Verified worktree settings, drafts, search, project overrides and reload.");
} catch (error) {
  if (shots) await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
