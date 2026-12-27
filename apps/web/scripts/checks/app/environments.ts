import { choose } from "@w-code/testing/ui";
import { remoteOnly } from "../../../../desktop/src/remoteOnly";
import { chromium } from "playwright";
import { rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { startHost } from "@w-code/server";
import { memorySecrets } from "@w-code/connect/secrets";
import { WindowDirectory } from "@w-code/connect";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const assets = repoPath("dist");
  const one = await fixture(),
    two = await fixture();
  for (const item of [one, two])
    defer(() => rm(item.profile, { recursive: true, force: true, maxRetries: 10 }));
  const secret = memorySecrets();
  let restart: boolean | undefined;
  const here = startHost({
    ...one,
    assets,
    connect: { directory: new WindowDirectory() },
    remote: { profile: one.profile, machineSecrets: () => secret },
    chooseFolder: async () => undefined,
    localEnvironment: (on) => {
      restart = on;
    },
  });
  defer(() => here.close());
  const there = startHost({
    ...two,
    assets,
    remote: { profile: two.profile, bind: { lan: "127.0.0.1", port: 0 } },
  });
  defer(() => there.close());
  const access = async (action: unknown) => {
    const res = await fetch(there.origin + "/api/access", {
      method: "POST",
      headers: { origin: there.origin, authorization: "Bearer " + new URL(there.url).hash.slice(1) },
      body: JSON.stringify([action]),
    });
    assert.ok(res.ok);
    return res.json();
  };
  await access({ type: "network", mode: "lan" });
  await access({ type: "rename", label: "Studio" });
  const link = (await access({ type: "code" })).code.links[0].url;
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1366, height: 850 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.log(error.message);
  });
  page.setDefaultTimeout(15000);
  await page.goto(here.url);
  await page.locator(".workbench").first().waitFor();
  await page.keyboard.press("Control+,");
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  await button("Environments").click();
  await page.getByRole("group", { name: "Map of your machines" }).waitFor();
  if (process.env.WCB_ENV_SHOTS) await page.screenshot({ path: process.env.WCB_ENV_SHOTS + "/env.png" });
  const local = page.getByRole("switch", { name: "Local environment" });
  await local.click();
  await button("Cancel").click();
  assert.equal(restart, undefined);
  await button("Add environment").click();
  if (process.env.WCB_ENV_SHOTS)
    await page.screenshot({ path: process.env.WCB_ENV_SHOTS + "/env-add.png" });
  const dialog = page.getByRole("dialog", { name: "Add Environment", exact: true });
  await dialog.getByLabel("Pairing code").fill("https://example.test/relay/pair#test.key");
  assert.equal(
    await dialog.getByLabel("Host", { exact: true }).inputValue(),
    "https://example.test/relay",
  );
  await dialog.getByLabel("Host", { exact: true }).fill(link);
  assert.equal(await dialog.getByLabel("Pairing code").inputValue(), new URL(link).hash.slice(1));
  await dialog.getByRole("button", { name: "Add environment" }).click();
  await page.locator(".wc-node").filter({ hasText: "Studio" }).waitFor();
  await button("List").click();
  await button("Permissions").click();
  await page.getByText("View threads", { exact: true }).waitFor();
  await button("Permissions").click();
  await page.getByRole("switch", { name: "Switch off Studio" }).click();
  await page.getByRole("switch", { name: "Switch on Studio" }).click();
  await page.getByRole("switch", { name: "Switch off Studio" }).waitFor();
  await button("More actions for Studio").click();
  await page.getByRole("menuitem", { name: "Pin", exact: true }).click();
  await page.getByText("Pinned", { exact: true }).last().waitFor();
  await page.getByRole("switch", { name: "Automatically balance load" }).click();
  await page.getByRole("button", { name: /Load balancing/ }).click();
  await choose(page.getByLabel("Studio load preference"), "100");
  await page.getByRole("button", { name: /Pull request sharing/ }).click();
  await choose(page.getByLabel("Studio pull request routing"), "read");
  await button("Link an environment").click();
  await page.getByRole("checkbox", { name: "Studio" }).check();
  await button("Link").click();
  await button("Forget").waitFor();
  if (process.env.WCB_ENV_SHOTS)
    await page.screenshot({ path: process.env.WCB_ENV_SHOTS + "/env-list.png" });
  await button("Map").click();
  await page.getByRole("searchbox", { name: "Find a machine on the map" }).fill("studio");
  await page.keyboard.press("Enter");
  await button("Add route").waitFor();
  await page.setViewportSize({ width: 700, height: 800 });
  await button("Map").waitFor({ state: "hidden" });
  await button("Forget").click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Forget" }).click();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  await button("Forget").waitFor({ state: "hidden" });
  await local.click();
  await button("Restart and turn off").click();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  assert.equal(restart, false);
  await page.goto("about:blank");
  await here.close();
  const picker = remoteOnly(
    one.database,
    assets,
    { profile: one.profile, machineSecrets: () => secret, openMachine() {} },
    (on) => {
      restart = on;
    },
  );
  defer(() => picker.close());
  await page.goto(picker.url);
  await page.getByText("Studio", { exact: true }).first().waitFor();
  await button("More actions for Studio").click();
  await page.getByRole("menuitem", { name: /Remove from this device/ }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Remove" }).click();
  await page.getByText("No saved remote environments").waitFor();
  assert.equal(await local.getAttribute("aria-checked"), "false");
  await local.click();
  await button("Restart and turn on").click();
  await page.getByRole("alertdialog").waitFor({ state: "hidden" });
  assert.equal(restart, true);
  assert.deepEqual(errors, []);
});
