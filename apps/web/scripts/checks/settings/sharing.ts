// Run after build:web. The test only exposes a disposable host on loopback.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    connect: {},
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({
    viewport: { width: 1376, height: 900 },
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(7500);
  const shot = async (name: string) => {
    if (process.env.WCB_SETTINGS_SHOTS)
      await page.screenshot({
        path: process.env.WCB_SETTINGS_SHOTS + "/" + name + ".png",
        animations: "disabled",
      });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const toggle = (name: string) => page.getByRole("switch", { name, exact: true });
  try {
    await page.goto(host.url);
    await page.locator(".we-input").first().waitFor();
    await page.keyboard.press("Control+,");
    await page
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Sharing & access" })
      .click();
    await toggle("Enable network access").waitFor();
    await shot("sharing");
    await toggle("Enable network access").click();
    await button("Enable").click();
    await page.locator("#pref-endpoint-0").waitFor();
    await button("Create link").click();
    await page.getByPlaceholder("e.g. Living room iPad").fill("Study tablet");
    await button("Read only").click();
    await shot("create");
    await page
      .getByRole("dialog", { name: "Create pairing link" })
      .getByRole("button", { name: "Create link" })
      .click();
    const code = await page.getByLabel("Pairing code", { exact: true }).innerText();
    assert.match(code, /^[A-Z0-9]{4}(-[A-Z0-9]{4}){2}$/);
    await shot("pairing");
    await page.keyboard.press("Escape");
    await page.getByRole("button", { name: /Study tablet/ }).click();
    await button("Revoke").click();
    await page.getByRole("button", { name: /Study tablet/ }).waitFor({ state: "detached" });
    await toggle("Require approval for new devices").click();
    await page.locator('#pref-connect-device-approval [aria-checked="true"]').waitFor();
    await button("Create link").click();
    await page.getByPlaceholder("e.g. Living room iPad").fill("Read-only browser");
    await button("Read only").click();
    await page
      .getByRole("dialog", { name: "Create pairing link" })
      .getByRole("button", { name: "Create link" })
      .click();
    const second = await page.getByLabel("Pairing code", { exact: true }).innerText();
    const pair = await page.locator(".access-qr p").innerText();
    const guest = await browser.newPage();
    guest.setDefaultTimeout(10000);
    guest.on("pageerror", (error) => errors.push(error.message));
    await guest.goto(pair + "#" + second);
    await guest.getByRole("button", { name: "Pair", exact: true }).click();
    await button("Approve").click();
    await guest.locator(".threadbar").waitFor();
    await guest.keyboard.press("Control+,");
    await guest
      .getByRole("navigation", { name: "Settings sections" })
      .getByRole("button", { name: "Sharing & access" })
      .click();
    await guest.getByRole("table", { name: "Clients" }).waitFor();
    assert.equal(await guest.getByRole("button", { name: "Create link" }).count(), 0);
    assert.equal(
      await guest.getByRole("switch", { name: "Allow the preview tunnel" }).isDisabled(),
      true,
    );
    await guest.locator(".access-permissions summary").click();
    await guest.getByRole("row", { name: "Manage access Denied" }).waitFor();
    await button("Sign out all other clients").click();
    await page
      .getByRole("alertdialog")
      .getByRole("button", { name: "Sign out all other clients" })
      .click();
    await guest.waitForURL(pair);
    await guest.close();
    await button("Use in another app (MCP)").click();
    await toggle("Use W Code from other agents (MCP)").click();
    await page.locator(".access-dialog pre").waitFor();
    await button("Done").click();
    await page
      .locator("#pref-mcp-url")
      .getByText(/127.0.0.1/)
      .waitFor();
    await toggle("Allow the preview tunnel").click();
    await page.locator('#pref-preview-tunnel [aria-checked="true"]').waitFor();
    await page.locator(".access-permissions summary").click();
    await page.getByRole("table", { name: "Your permissions" }).waitFor();
    await page.setViewportSize({ width: 540, height: 750 });
    await page.locator(".pref-scroll").evaluate((el) => (el.scrollTop = 0));
    await shot("sharing-narrow");
    assert.equal(
      await page.locator(".pref-scroll").evaluate((el) => el.scrollWidth > el.clientWidth + 2),
      false,
    );
    assert.deepEqual(errors, []);
  } catch (e) {
    await shot("sharing-error");
    console.log(errors);
    throw e;
  }
});
