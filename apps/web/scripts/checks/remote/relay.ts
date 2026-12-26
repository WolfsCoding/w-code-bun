// Run after build:web. One computer is reached through a relay: set up in the panel, paired with
// its link, used from another computer and turned off. The relay and both hosts run in this
// process on loopback. Screenshots go to the folder given, or artifacts/relay.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import { startRelay } from "@w-code/remote/relay";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/relay");
await mkdir(shots, { recursive: true });
const accessKey = "a-key-only-for-this-script";
const relay = startRelay({ accessKey, port: 0 });
const secrets = new Map<string, SecretStore>();
async function machine() {
  const project = await fixture();
  const host = startHost({
    database: project.database,
    assets: repoPath("dist"),
    connect: {},
    run: async (_, emit) => emit({ type: "text", value: "Answered over there" }),
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      machineSecrets(id) {
        if (!secrets.has(id)) secrets.set(id, memorySecrets());
        return secrets.get(id)!;
      },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
  return { ...project, host };
}
const here = await machine();
const there = await machine();

const browser = await chromium.launch();
const errors: string[] = [];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
const context = await browser.newContext({
  viewport: { width: 1450, height: 950 },
  locale: "en-US",
  reducedMotion: "reduce",
  permissions: ["clipboard-read", "clipboard-write"],
});
context.setDefaultTimeout(8000);
context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
async function connectPanel(url: string) {
  const page = await context.newPage();
  await page.goto(url);
  await page.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  return page;
}
try {
  const far = await connectPanel(there.host.url);
  await button(far, "Sharing & access").first().click();
  await button(far, "Set up…").click();
  await far.getByLabel("Relay address").fill(relay.url);
  await far.getByLabel("Access key").fill("not-the-access-key");
  await button(far, "Connect").click();
  await far.getByText("The relay refused this computer. Check the access key.").waitFor();
  assert.ok(await button(far, "Pair a device").isDisabled());
  await shot(far, "refused");
  await far.getByLabel("Access key").fill(accessKey);
  await button(far, "Connect").click();
  await far.getByText("Connected to " + relay.url).waitFor();
  await button(far, "Local network").click();
  await button(far, "Pair a device").click();
  await far.getByRole("combobox", { name: "Address" }).click();
  await far.getByRole("option", { name: /^Relay · / }).click();
  await far.getByText(/paste the link in W Code on another computer/).waitFor();
  await shot(far, "pair");
  await button(far, "Copy link").click();
  await far.getByText("Copied").waitFor();
  const link = await far.evaluate(() => navigator.clipboard.readText());

  const near = await connectPanel(here.host.url);
  await button(near, "Add a machine").click();
  await near.getByLabel("Pairing link").fill(link);
  await button(near, "Pair").click();
  const open = near.getByRole("button", { name: /^Open / });
  await open.waitFor();
  await near.getByText(/^Relay · 127\.0\.0\.1:\d+ · Connected$/).waitFor();
  await shot(near, "listed");
  const popup = context.waitForEvent("page");
  await open.click();
  const other = await popup;
  await other.waitForURL(/^http:\/\/127\.0\.0\.1:\d+\/$/);
  await other.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  const composer = other.getByLabel("Message agent");
  await composer.fill("Say something");
  await composer.press("Enter");
  await other.getByText("Answered over there", { exact: true }).waitFor();
  await shot(other, "used");

  await button(far, "Turn off").click();
  await button(far, "Set up…").waitFor();
  const path = new URL(other.url()).origin + "/.well-known/w-code-bun";
  await assert.rejects(fetch(path), "Nothing answers through the relay any more");
  await shot(far, "off");
  assert.deepEqual(errors, []);
  console.log("The relay works. Screenshots are in " + shots);
} catch (error) {
  for (const [i, page] of context.pages().entries()) await shot(page, "failed-" + i);
  throw error;
} finally {
  await browser.close();
  for (const { host, profile } of [here, there]) {
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
  await relay.stop();
}
