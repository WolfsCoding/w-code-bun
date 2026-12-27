// Run after build:web. The host uses a disposable browser and a synthetic import source.
import assert from "node:assert/strict";
import { join } from "node:path";
import { html, inBrowserPane } from "@w-code/testing/browserPane";
import { firefoxFixture } from "@w-code/testing/firefox";

await inBrowserPane(
  "settings",
  () => html("<title>Example</title><h1>Agent preview</h1>"),
  async ({ page, project, host, site, errors, button, pane, shot }) => {
    const source = join(project.profile, "firefox");
    process.env.WCB_FIREFOX_PROFILES = source;
    await firefoxFixture(source);
    const dialog = page.getByRole("dialog", { name: "Settings", exact: true });
    const menu = (name: string) => page.getByRole("menuitem", { name, exact: true }).click();
    const settings = async () => {
      await page.keyboard.press("Control+,");
      await dialog.locator('[data-section="Browser"]').click();
    };
    const close = async () => {
      await dialog.getByRole("button", { name: "Close", exact: true }).click();
      await dialog.waitFor({ state: "detached" });
    };
    await settings();
    await page.setViewportSize({ width: 1400, height: 1370 });
    await shot("browser", { looks: true });
    await dialog.getByRole("button", { name: "Add profile" }).click();
    await menu("Blank profile");
    const rename = dialog.getByLabel("Rename New profile");
    await rename.fill("Work");
    await rename.press("Enter");
    const options = dialog.getByLabel("Work options");
    await options.click();
    await menu("Set as default");
    await dialog.locator(".pref-browser-profiles > .row").nth(1).getByText("Default").waitFor();
    await shot("profiles");
    await dialog.getByRole("button", { name: "Add profile" }).click();
    await menu("Firefox");
    const wizard = page.getByRole("dialog", { name: "Import sign-ins" });
    await wizard.getByText("Firefox · default").click();
    await wizard.getByText("127.0.0.1").click();
    await wizard.getByRole("button", { name: "Import 1 site" }).click();
    await wizard.getByText(/1 cookie imported/).waitFor();
    await wizard.getByRole("button", { name: "Close" }).click();
    await dialog.getByLabel("Rename Firefox").waitFor();
    await dialog.getByLabel("Show key presses in recordings").click();
    await dialog.getByLabel("Show mouse presses in recordings").click();
    await dialog.getByLabel("Auto-show floating preview").click();
    await close();
    await button("New tab").click();
    await pane.locator(".wb-profile").getByText("Work").waitFor();
    const thread = await page
      .locator('[data-thread]:has([aria-current="page"])')
      .getAttribute("data-thread");
    await button("Hide browser").click();
    await pane.waitFor({ state: "detached" });
    const floating = page.getByRole("region", { name: "Floating page" });
    await host.browser!.agent.open(thread!, site.url.href, undefined);
    assert.equal(await floating.count(), 0);
    await host.browser!.agent.open(thread!, site.url.href, undefined, undefined, true);
    await floating.locator("canvas").waitFor({ timeout: 15000 });
    await page.keyboard.press("Control+Shift+j");
    await pane.waitFor();
    await settings();
    assert.equal(
      await dialog
        .getByLabel("Auto-show floating preview", { exact: true })
        .getAttribute("aria-checked"),
      "false",
    );
    assert.equal(
      await dialog.getByLabel("Show key presses in recordings").getAttribute("aria-checked"),
      "true",
    );
    const alert = page.getByRole("alertdialog");
    await options.click();
    await menu("Clear cookies and cache");
    await alert.getByRole("button", { name: "Clear data" }).click();
    await dialog.getByText(/Cleared Work/).waitFor({ timeout: 15000 });
    await options.click();
    await menu("Remove profile and data");
    await alert.getByRole("button", { name: "Remove profile" }).click();
    await options.waitFor({ state: "detached" });
    await dialog.locator(".pref-browser-profiles > .row").first().locator("small").waitFor();
    await close();
    await button("New tab").click();
    assert.equal(await pane.locator(".wb-profile").count(), 0);
    // Test hosts do not offer W Connect.
    for (const error of errors.splice(0)) assert.match(error, /400/);
  },
  { desktop: true },
);
