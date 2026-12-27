// After build:web. The desktop shortcuts use a fake quit callback and a disposable profile.
import assert from "node:assert/strict";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { createConnect, WindowDirectory } from "@w-code/connect";
import { memorySecrets } from "@w-code/connect/secrets";
import type { Methods } from "@w-code/contracts";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";
import { choose } from "@w-code/testing/ui";
import { withCleanup } from "../cleanup";

await withCleanup(async (defer) => {
  const project = await fixture();
  defer(() => rm(project.profile, { recursive: true, force: true }));
  let quits = 0;
  const directory = new WindowDirectory();
  const remote = (profile: string) => {
    const secrets = memorySecrets();
    return {
      profile,
      bind: { lan: "127.0.0.1", port: 0 },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
      machineSecrets: () => secrets,
    };
  };
  const host = startHost({
    ...project,
    assets: repoPath(process.env.WCB_GENERAL_PREVIEW ?? "dist"),
    run: async () => {},
    connect: { directory },
    remote: remote(project.profile),
    chooseFolder: async () => undefined,
    quit: () => {
      quits++;
    },
  });
  defer(() => host.close());
  const second = await fixture();
  defer(() => rm(second.profile, { force: true, recursive: true }));
  const linked = startHost({
    ...second,
    assets: repoPath(process.env.WCB_GENERAL_PREVIEW ?? "dist"),
    run: async () => {},
    remote: remote(second.profile),
  });
  defer(() => linked.close());
  async function rpc<M extends keyof Methods>(
    target: typeof host,
    method: M,
    ...args: Parameters<Methods[M]>
  ) {
    const result = await fetch(target.origin + "/api/" + method, {
      method: "POST",
      headers: { authorization: "Bearer " + new URL(target.url).hash.slice(1), origin: target.origin },
      body: JSON.stringify(args),
    });
    if (!result.ok) throw Error(await result.text());
    return (await result.json()) as ReturnType<Methods[M]>;
  }
  await rpc(linked, "access", { type: "network", mode: "lan" });
  const { code } = await rpc(linked, "access", { type: "code" });
  const { machines } = await rpc(host, "machines", { type: "add", link: code!.links[0].url });
  await rpc(host, "machines", { type: "settings", id: machines[0].id, patch: { link: "full" } });
  const db = new Database(":memory:");
  defer(async () => db.close());
  const peer = createConnect(db, "peer", { directory, activity: () => 0 });
  defer(async () => peer.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1440, height: 900 }, locale: "fr-FR" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    errors.push(error.message);
    console.error(error.stack);
  });
  await page.goto(host.url);
  await page.locator(".threadbar").waitFor();
  await rpc(host, "connect", { type: "share", value: true });
  const { nearby } = await peer.connect({ type: "snapshot" });
  await peer.connect({ type: "request", id: nearby[0].id });
  await page.locator(".notice").getByRole("button", { name: "Review" }).click({ timeout: 10000 });
  await page.locator(".wc-connect:visible").getByRole("button", { name: "Deny", exact: true }).click();
  assert.equal((await peer.connect({ type: "snapshot" })).machines[0].status, "denied");
  const settings = page.locator(".pref-modal");
  const label = (name: string) => settings.getByLabel(name, { exact: true });
  const open = async () => {
    await page.locator(".threadbar").waitFor();
    await page.keyboard.press("Control+,");
    await settings.waitFor();
  };
  await open();
  assert.deepEqual(await settings.locator(".pref-heading h2").allTextContents(), [
    "Notifications",
    "Sidebar",
    "Confirmations",
    "Display",
    "Privacy & telemetry",
  ]);
  assert.equal(await settings.locator(".pref-row").count(), 16);
  assert.equal(await label("Language").count(), 0);
  if (process.env.WCB_SETTINGS_SHOTS)
    await page.screenshot({ path: process.env.WCB_SETTINGS_SHOTS + "/general.png" });
  const quiet = label("Only when a thread needs you");
  assert(await quiet.isDisabled());
  await choose(label("Thread notifications"), "sound");
  assert.equal(await settings.locator(".pref-row").count(), 16);
  await quiet.click();
  await label("W Connect join requests").click();
  await label("Show usage consumed").click();
  await label("Archive confirmation").click();
  const mode = label("Quit shortcut");
  const press = () => page.keyboard.press("Control+q");
  await press();
  await page.locator(".quit-hint").waitFor();
  assert.equal(quits, 0);
  await press();
  await page.locator(".quit-hint").waitFor({ state: "detached" });
  await choose(mode, "double-click");
  assert.equal(quits, 1);
  await page.keyboard.press("Control+q", { delay: 1300 });
  assert.equal(quits, 1);
  await press();
  await press();
  await choose(mode, "hold");
  assert.equal(quits, 2);
  await page.keyboard.press("Control+q", { delay: 1300 });
  assert.equal(quits, 3);
  await choose(mode, "direct");
  await press();
  const level = label("Telemetry level");
  await choose(level, "minimal");
  await page.getByRole("alertdialog").getByRole("button", { name: "Cancel" }).click();
  assert.equal(await level.innerText(), "Off");
  assert.equal(quits, 4);
  await choose(level, "full");
  await page.getByRole("button", { name: "Use Full", exact: true }).click();
  await settings.getByText("Apply everywhere").click();
  assert.equal((await rpc(linked, "telemetrySettings")).tier, "off");
  const check = page.getByRole("alertdialog").getByRole("checkbox");
  assert(!(await check.isChecked()));
  await check.check();
  await page.getByRole("button", { name: "Use Full", exact: true }).click();
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal((await rpc(linked, "telemetrySettings")).tier, "full");
  await settings.getByText("Learn more").click();
  await page
    .getByRole("dialog", { name: "Privacy & telemetry", exact: true })
    .getByRole("button", { name: "Close" })
    .click();
  await page.reload();
  await open();
  assert.equal(await level.innerText(), "Full");
  assert.equal(await mode.innerText(), "Direct");
  assert.equal(await quiet.getAttribute("aria-checked"), "true");
  assert.equal(await label("W Connect join requests").getAttribute("aria-checked"), "false");
  assert.equal(await label("Show usage consumed").getAttribute("aria-checked"), "true");
  await choose(level, "off");
  await page.getByRole("button", { name: "Turn off", exact: true }).click();
  await page.getByRole("alertdialog").waitFor({ state: "detached" });
  assert.equal((await rpc(linked, "telemetrySettings")).tier, "off");
  await page.keyboard.press("Escape");
  const bar = page.locator(".threadbar");
  const row = bar.locator(".tb-row").filter({ hasText: "Add keyboard shortcuts" });
  await row.hover();
  await row.getByLabel("Settle Thread", { exact: true }).click();
  await bar.locator(".tb-toggle").filter({ hasText: "Settled" }).click();
  await row.hover();
  await row.getByLabel("Archive Thread", { exact: true }).click();
  await row.getByLabel("Confirm archive", { exact: true }).click();
  await row.waitFor({ state: "detached" });
  assert.equal(await page.getByRole("alertdialog").count(), 0);
  await open();
  await page.setViewportSize({ width: 390, height: 750 });
  assert(await settings.locator(".pref-scroll").evaluate((el) => el.clientWidth === el.scrollWidth));
  assert.deepEqual(errors, []);
  console.log("General settings and desktop quit modes passed");
});
