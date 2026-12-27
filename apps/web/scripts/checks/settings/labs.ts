// Run after build:web. Uses the real settings store with a disposable profile.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  popouts: { open() {}, close() {}, setTitle() {}, showMain() {} },
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1376, height: 1050 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7500);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const toggle = (name: string) => settings.getByRole("switch", { name, exact: true });
  async function labs() {
    await page.locator(".threadbar").waitFor();
    await page.keyboard.press("Control+,");
    await button("Labs").click();
    await settings.getByRole("heading", { name: "Beta" }).waitFor();
  }
  await labs();
  await button("Dismiss").waitFor();
  if (process.argv[2]) await settings.screenshot({ path: process.argv[2] });
  await button("Dismiss").click();
  assert.equal(await toggle("Two-line folder rows").count(), 0);
  await toggle("Boring sidebar (group by project)").click();
  await toggle("Two-line folder rows").click();
  await toggle("Thread groups").click();
  await toggle("Group color background").click();
  await toggle("Thread pop-out windows").click();
  const kept = settings.getByLabel("Skipped runs kept", { exact: true });
  assert.equal(await kept.count(), 0);
  await toggle("Workflows").click();
  assert.equal(await kept.inputValue(), "500");
  await kept.fill("17");
  await kept.press("Enter");
  await button("Reset skipped runs kept to default").click();
  assert.equal(await kept.inputValue(), "500");
  await toggle("Broadcast mode").click();
  await page.evaluate(() => {
    const p = document.createElement("p");
    p.id = "mask-test";
    p.innerHTML = "person<span>@example.com</span> 192.0.2.1";
    document.body.append(p);
  });
  await page.waitForFunction(() =>
    document.querySelector("#mask-test span")?.hasAttribute("data-broadcast-highlight"),
  );
  assert.equal(await page.locator("#mask-test").textContent(), "person@example.com 192.0.2.1");
  await toggle("Broadcast mode").click();
  assert.equal(await page.locator("[data-broadcast-highlight]").count(), 0);
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/preferences") &&
      !!r.request().postData()?.includes("backgroundCompactionEnabled"),
  );
  await toggle("Background compaction").click();
  assert((await saved).ok());
  await page.reload();
  await labs();
  assert.equal(await button("Dismiss").count(), 0);
  for (const name of [
    "Two-line folder rows",
    "Thread groups",
    "Thread pop-out windows",
    "Workflows",
    "Background compaction",
  ])
    assert.equal(await toggle(name).getAttribute("aria-checked"), "true", name);
  await page.setViewportSize({ width: 450, height: 790 });
  assert(await settings.locator(".pref-page").evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  console.log("Labs interactions, masking, layout and persistence passed");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 3 });
}
