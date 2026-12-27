// Run after building the workbench. Uses a disposable profile and fake limits.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { choose } from "@w-code/testing/ui";

const project = await fixture();
const host = startHost({
  ...project,
  assets: repoPath(process.argv[2] ?? "dist"),
  run: async () => {},
  limits: async () => [
    { provider: "codex", checkedAt: Date.now(), windows: [{ label: "Weekly", usedPercent: 100 }] },
  ],
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1350, height: 890 }, locale: "en-US" });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    errors.push(e.message);
    console.error(e.message);
  });
  const settings = page.getByRole("dialog", { name: "Settings", exact: true });
  const label = (name: string) => settings.getByLabel(name, { exact: true });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  async function open() {
    await page.locator(".threadbar").waitFor();
    await page.keyboard.press("Control+,");
    await button("Threads").click();
    await label("Clone into host folders").waitFor();
  }
  async function shot(name: string) {
    if (process.argv[3])
      await settings.screenshot({ path: process.argv[3] + "/" + name + ".png", animations: "disabled" });
  }
  await page.goto(host.url);
  await open();
  assert.deepEqual(await settings.locator(".pref-page section h2").allTextContents(), [
    "New projects",
    "New threads",
    "Snooze",
    "Usage limits",
    "Auto-settle",
    "Text generation",
  ]);
  assert.deepEqual(await settings.locator(".pref-page section").nth(1).locator("h3").allTextContents(), [
    "Model",
    "Fallback model",
    "Permissions",
    "Workspace",
  ]);
  await shot("top");
  await label("Clone into host folders").click();
  await button("Fallback model").click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await picker.getByRole("button", { name: "Claude Code", exact: true }).click();
  const picked = await picker.getByRole("option").first().innerText();
  await picker.getByRole("option").first().click();
  await choose(label("Fallback reasoning effort"), "medium");
  await button("Add option").click();
  const rows = settings.getByRole("group", { name: /^Snooze option/ });
  assert.equal(await rows.count(), 6);
  await rows.last().getByLabel("Amount").fill("37");
  await rows.last().getByLabel("Amount").press("Enter");
  await label("Resume after usage limits").click();
  await settings.getByText(/Menu now:.*37 minutes/).waitFor();
  await shot("middle");
  const days = label("Days of inactivity before auto-settle");
  await days.fill("91");
  await days.press("Enter");
  assert.equal(await days.inputValue(), "7");
  await days.fill("13");
  await days.press("Enter");
  await button("Advanced").click();
  await choose(label("Response streaming"), "turn");
  await label("Thread title instructions").fill("  Start with a verb.  ");
  await label("Thread title instructions").blur();
  await shot("bottom");
  await button("Close").click();
  await page.keyboard.press("Control+n");
  await page.locator("button.model").filter({ hasText: picked.trim() }).first().waitFor();
  await page.reload();
  await open();
  assert.equal(await label("Clone into host folders").getAttribute("aria-checked"), "true");
  assert.equal(await label("Resume after usage limits").getAttribute("aria-checked"), "true");
  assert.equal(await days.inputValue(), "13");
  await button("Advanced").click();
  assert.equal(await label("Thread title instructions").inputValue(), "Start with a verb.");
  assert.equal(await label("Response streaming").innerText(), "Wait for the full response");
  await button("Advanced").click();
  await button("Reset Fallback model").click();
  assert.equal(await button("Fallback model").innerText(), "None");
  await label("Project scope").click();
  await page.getByRole("option", { name: "orbit", exact: true }).click();
  assert.equal(await button("Fallback model").count(), 0);
  assert.equal(await label("Clone into host folders").count(), 0);
  assert.equal(await rows.count(), 0);
  await button("Advanced").click();
  await choose(label("Response streaming"), "paragraph");
  await choose(label("Default workspace"), "worktree");
  await choose(label("Default permissions"), "approval-required");
  await button("Reset Workspace").click();
  await label("Project scope").click();
  await page.getByRole("option", { name: "All projects", exact: true }).click();
  await button("Advanced").click();
  assert.equal(await label("Response streaming").innerText(), "Wait for the full response");
  await page.setViewportSize({ width: 680, height: 840 });
  await label("Clone into host folders").scrollIntoViewIfNeeded();
  await shot("narrow");
  const content = settings.locator(".pref-page");
  assert(await content.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  console.log("Threads settings passed");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
