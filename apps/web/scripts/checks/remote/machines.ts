// Run after build:web. Another machine: added with its pairing link, opened in a tab of its own
// and removed, plus what a refused SSH login says. Both hosts run in this process on loopback.
// "ssh" is a fake and no key or config is read. Screenshots go to the folder given, or
// artifacts/machines.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/machines");
await mkdir(shots, { recursive: true });
const secrets = new Map<string, SecretStore>();
async function machine() {
  const project = await fixture();
  const host = startHost({
    database: project.database,
    assets: repoPath("dist"),
    connect: {},
    run: async () => {},
    remote: {
      profile: project.profile,
      bind: { lan: "127.0.0.1", port: 0 },
      machineSecrets(id) {
        if (!secrets.has(id)) secrets.set(id, memorySecrets());
        return secrets.get(id)!;
      },
      exec: async (command) =>
        command === "ssh"
          ? { code: 255, stdout: "", stderr: "Host key verification failed." }
          : { code: 1, stdout: "", stderr: "" },
    },
  });
  return { ...project, host };
}
const here = await machine();
const there = await machine();
const token = new URL(there.host.url).hash.slice(1);
async function access(...args: unknown[]) {
  const response = await fetch(there.host.origin + "/api/access", {
    method: "POST",
    headers: { origin: there.host.origin, authorization: "Bearer " + token },
    body: JSON.stringify(args),
  });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
await access({ type: "network", mode: "lan" });
const link: string = (await access({ type: "code" })).code.links[0].url;

const browser = await chromium.launch();
const errors: string[] = [];
const button = (page: Page, name: string) => page.getByRole("button", { name, exact: true });
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 950 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
  context.setDefaultTimeout(8000);
  context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
  const page = await context.newPage();
  await page.goto(here.host.url);
  await page.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  await button(page, "Add a machine").click();
  await page.getByLabel("SSH address").fill("ada@studio");
  await button(page, "Connect").click();
  await page.getByText(/does not know the key of ada@studio/).waitFor();
  assert.equal(context.pages().length, 1, "A failed connection leaves no empty tab");
  await shot(page, "ssh-refused");
  await page.getByLabel("Pairing link").fill(link);
  await button(page, "Pair").click();
  const open = page.getByRole("button", { name: /^Open / });
  await open.waitFor();
  await shot(page, "listed");

  const popup = context.waitForEvent("page");
  await open.click();
  const other = await popup;
  await other.waitForURL(new URL(link).origin + "/");
  await other.getByText("Improve project search").first().waitFor();
  assert.equal(await other.evaluate(() => window.opener), null);
  assert.equal(new URL(other.url()).hash, "", "The session leaves the address bar");
  await shot(other, "opened");

  await page.getByRole("button", { name: /^Remove / }).click();
  await button(page, "Remove").click();
  await open.waitFor({ state: "detached" });
  // Signed out over there too, so its open tab is out at once.
  await other.waitForURL(/\/pair$/);
  assert.deepEqual((await access({ type: "snapshot" })).devices, []);
  assert.deepEqual(errors, []);
  console.log("Another machine works. Screenshots are in " + shots);
} catch (error) {
  for (const [i, open] of browser.contexts()[0].pages().entries()) await shot(open, "failed-" + i);
  throw error;
} finally {
  await browser.close();
  for (const { host, profile } of [here, there]) {
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
