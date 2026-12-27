// Run after build:web. Exercise the live controls and the persisted layout.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
const project = await fixture();
const host = startHost({ ...project, assets: repoPath("dist"), run: async () => {} });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1480, height: 940 },
    reducedMotion: "no-preference",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const field = (id: string) => page.locator("#pref-" + id);
  const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
  const open = async () => {
    await page.locator(".we-input").first().waitFor();
    await page.keyboard.press("Control+,");
    await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
    await field("chatWidth").waitFor();
  };
  await open();
  // Both preferences must stop motion, including the dialog's separate backdrop.
  const motion = () =>
    dialog.evaluate((el) =>
      [getComputedStyle(el.querySelector(".pref-page")!), getComputedStyle(el, "::backdrop")].map(
        (style) => style.transitionDuration !== "0s",
      ),
    );
  const reduce = field("reducedMotion").getByRole("switch");
  assert.deepEqual(await motion(), [true, true]);
  await reduce.click();
  assert.deepEqual(await motion(), [false, false]);
  await reduce.click();
  await page.emulateMedia({ reducedMotion: "reduce" });
  assert.deepEqual(await motion(), [false, false]);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  assert.deepEqual(await motion(), [true, true]);
  await field("sidebarRowLayout").getByText("Customize").click();
  const modal = page.getByRole("dialog", { name: "Sidebar thread rows" });
  const checkFooter = async () => {
    const gaps = await modal.locator(".wc-confirm-actions").evaluate((footer) => {
      if (!(footer instanceof HTMLElement)) throw Error("Missing dialog footer");
      const dialog = footer.closest("dialog")!;
      return {
        left: footer.offsetLeft,
        right: dialog.clientWidth - footer.offsetLeft - footer.offsetWidth,
        bottom: dialog.clientHeight - footer.offsetTop - footer.offsetHeight,
      };
    });
    assert.deepEqual(gaps, { left: 0, right: 0, bottom: 0 });
  };
  await checkFooter();
  await modal.getByLabel("Move Branch", { exact: true }).press("ArrowUp");
  await modal.getByText("Same height").click();
  await modal.getByText("Done", { exact: true }).click();
  await field("threadDetails").locator(".pref-action").click();
  await page.getByRole("menuitemcheckbox", { name: "Usage limits" }).click();
  await page.keyboard.press("Escape");
  await field("mathRenderingEnabled").getByRole("switch").click();
  await field("htmlPreviewWidth").locator(".wc-select").click();
  await page.getByRole("option", { name: "Full", exact: true }).click();
  await dialog.getByText("Advanced", { exact: true }).first().click();
  await field("environmentIdentificationMode").locator(".wc-select").click();
  await page.getByRole("option", { name: "Nightly artwork" }).click();
  await page.locator(".tb-art svg").waitFor({ state: "attached" });
  await field("panelAnimations").getByRole("slider").press("End");
  await field("panelAnimations").getByRole("button", { name: "Replay panel animation preview" }).click();
  await dialog.getByText("Advanced", { exact: true }).last().click();
  await field("separateFonts").getByRole("switch").click();
  await field("terminalFont").waitFor();
  await page.reload();
  await open();
  assert.equal(
    await field("mathRenderingEnabled").getByRole("switch").getAttribute("aria-checked"),
    "true",
  );
  assert.match(await field("threadDetails").innerText(), /12 of 16 on/);
  assert.match(await field("htmlPreviewWidth").innerText(), /Full/);
  await page.setViewportSize({ width: 390, height: 750 });
  await field("promptFont").waitFor();
  assert(await dialog.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await field("sidebarRowLayout").getByText("Customize").click();
  await modal.locator('[data-line="bottom"] [data-item="branch"]').waitFor();
  await checkFooter();
  assert(await modal.evaluate((el) => el.scrollWidth <= el.clientWidth));
  assert.deepEqual(errors, []);
  console.log("Appearance settings and layouts survived reload and fit on a phone.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
