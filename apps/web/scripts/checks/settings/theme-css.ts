// Run after build:web. A theme's own CSS is tried before it is kept, turns off by itself, turns off
// by shortcut when nothing on the page can be used, and loads nothing from another server.
// WCB_CSS_SHOTS=<folder> also saves screenshots.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const used = await fixture();
const host = startHost({ ...used, assets: repoPath("dist"), run: async () => {} });
const loads: string[] = [];
const outside = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch(request) {
    const { pathname } = new URL(request.url);
    // Other programs look at new local ports with a plain request for "/".
    if (pathname !== "/") loads.push(pathname);
    return new Response("");
  },
});
const browser = await chromium.launch();
const shots = process.env.WCB_CSS_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const settings = page.getByRole("dialog", { name: "Settings" });
  const editor = page.getByRole("dialog", { name: /^(Create|Edit) theme$/ });
  const trial = page.getByRole("alertdialog", { name: "Keep this CSS?" });
  const css = editor.getByRole("textbox", { name: "Custom CSS" });
  const toggle = settings.getByRole("switch", { name: "Custom CSS" });
  const composer = page.locator(".composer").first();
  const radius = () => composer.evaluate((node) => getComputedStyle(node).borderTopLeftRadius);
  const appearance = async () => {
    await page.keyboard.press("Control+,");
    await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  };

  await page.clock.install();
  await page.goto(host.url);
  await composer.waitFor();
  const before = await radius();
  await appearance();
  await settings.getByRole("button", { name: "Create theme" }).click();
  await editor.getByRole("textbox", { name: "Name" }).fill("Square");
  await editor.getByText("Custom CSS", { exact: true }).click();
  await css.fill(`@import "${outside.url}import.css";
@font-face { font-family: Away; src: url("${outside.url}font.woff2"); }
.composer { border-radius: 3px !important; font-family: Away;
  background-image: url("${outside.url}leak.png"); }`);
  await shot("css-editor");
  await editor.getByRole("button", { name: "Create theme" }).click();
  await trial.waitFor();
  assert.equal(await radius(), "3px");
  await shot("css-trial");

  // Nobody answers, so it goes away. The text stays in the theme.
  await page.clock.runFor(16_000);
  await trial.waitFor({ state: "detached" });
  assert.equal(await radius(), before);
  await toggle.waitFor();
  assert.equal(await toggle.getAttribute("aria-checked"), "false");

  await toggle.click();
  await trial.getByRole("button", { name: "Keep" }).click();
  await trial.waitFor({ state: "detached" });
  await page.clock.runFor(16_000);
  assert.equal(await toggle.getAttribute("aria-checked"), "true");
  await shot("css-kept");
  await page.reload();
  await composer.waitFor();
  assert.equal(await radius(), "3px");
  assert.deepEqual(loads, [], "Theme CSS reached another server");

  // CSS that hides everything, the question included, and that the user kept anyway.
  await appearance();
  await settings.getByRole("button", { name: "Edit Square" }).click();
  await css.fill("html { display: none !important; }");
  await editor.getByRole("button", { name: "Save theme" }).click();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).display === "none");
  await page.clock.runFor(16_000);
  await toggle.waitFor();
  await toggle.click();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).display === "none");
  await page.locator(".theme-trial [data-variant=primary]").dispatchEvent("click");
  await page.reload();
  await page.waitForFunction(() => getComputedStyle(document.documentElement).display === "none");
  await page.keyboard.press("Control+Alt+Shift+C");
  await composer.waitFor();
  await page.reload();
  await composer.waitFor();
  assert.deepEqual(errors, []);
  console.log("Theme CSS works.");
} finally {
  await browser.close();
  await host.close();
  outside.stop(true);
  await rm(used.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
