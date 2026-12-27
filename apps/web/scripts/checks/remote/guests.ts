// Run after build:web. Shares a thread, reads it in a second browser, asks for something there,
// takes it into the composer here and stops sharing. Then does it once more through a relay. The
// host and the relay run in this process on loopback.
// Screenshots go to the folder given, or artifacts/guests.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "@w-code/server";
import { startRelay } from "@w-code/remote/relay";
import type { AccessAction } from "@w-code/remote/types";
import { fixture } from "@w-code/testing/fixture";
import { noClis } from "@w-code/testing/noClis";
import { inLight } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/guests");
await mkdir(shots, { recursive: true });
const project = await fixture();
await noClis(project.profile);
const prompts: string[] = [];
let finish = () => {};
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  connect: {},
  run: async ({ prompt }, emit) => {
    prompts.push(prompt);
    emit({ type: "text", value: "**Reading** the tag index" });
    await new Promise<void>((resolve) => (finish = resolve));
    emit({ type: "text", value: ". It works now." });
  },
  remote: {
    profile: project.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
});
async function access(action: AccessAction) {
  const response = await fetch(host.origin + "/api/access", {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify([action]),
  });
  assert.ok(response.ok, await response.text());
}
await access({ type: "network", mode: "lan" });
const accessKey = "a-key-only-for-this-script";
const relay = startRelay({ accessKey, port: 0, assets: repoPath("dist") });

const browser = await chromium.launch();
const errors: string[] = [];
const pages: Page[] = [];
async function open(url: string, size: { width: number; height: number }) {
  const context = await browser.newContext({ viewport: size, locale: "en-US", reducedMotion: "reduce" });
  context.setDefaultTimeout(8000);
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  pages.push(page);
  await page.goto(url);
  return page;
}
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
try {
  const owner = await open(host.url, { width: 1450, height: 950 });
  await owner
    .locator(".threadbar")
    .getByRole("button", { name: "Improve project search" })
    .first()
    .click();
  const dialog = owner.getByRole("dialog", { name: "Share with a guest" });
  await owner.getByRole("complementary", {name: "Threads"}).waitFor();
  await owner.keyboard.press("Control+,");
  await owner.getByRole("button", {name:"Labs",exact:true}).click();
  await owner.getByRole("switch", {name:"Guest links",exact:true}).click();
  await owner.keyboard.press("Escape");
  async function share() {
    await owner.getByRole("button", { name: "Thread actions" }).click();
    await owner.getByRole("menuitem", { name: "Move or share" }).click();
    await owner.getByText("Share with a guest…").click();
    assert.equal(await dialog.getByLabel("Allow files").count(), 0);
    await dialog.getByLabel("Allow messages").check();
  }
  await share();
  await dialog.getByLabel("Allow files").check();
  await shot(owner, "dialog");
  await dialog.getByRole("button", { name: "Create link" }).click();
  const link = (await dialog.locator("output").innerText()).trim();
  await shot(owner, "link");
  await dialog.getByRole("button", { name: "Done" }).click();
  const bar = owner.getByRole("complementary", { name: "Guest" });
  await bar.getByText("was not opened yet").waitFor();

  const guest = await open(link, { width: 420, height: 860 });
  await guest.getByText("What happens when the query is empty?").waitFor();
  assert.equal(new URL(guest.url()).hash, "", "The secret leaves the address bar");
  await bar.getByText("A guest can read this thread").waitFor();
  const second = await open(link, { width: 420, height: 860 });
  await second.getByText("someone already opened it").waitFor();
  await shot(second, "second-browser");
  await guest.reload();
  await guest.getByText("What happens when the query is empty?").waitFor();

  await guest.getByLabel("Message").fill("Could it also search tags?");
  const picture = await guest.screenshot();
  await guest.getByLabel("Files", { exact: true }).setInputFiles([
    { name: "sketch.png", mimeType: "image/png", buffer: picture },
    { name: "tags.csv", mimeType: "text/csv", buffer: Buffer.from("tag,count\nmaps,3\n") },
    { name: "notes.txt", mimeType: "text/plain", buffer: Buffer.from("not this one") },
  ]);
  await guest.getByRole("button", { name: "Remove notes.txt" }).click();
  await shot(guest, "attaching");
  await guest.getByRole("button", { name: "Ask the owner" }).click();
  await guest.getByText("Waits for the owner").waitFor();
  await shot(guest, "guest");
  await owner.getByText("The guest asks").waitFor();
  await owner.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>(".guest-bar li img");
    return image?.complete && image.naturalWidth > 0;
  });
  await shot(owner, "asked");
  await inLight(owner, host.url, () => shot(owner, "asked-light-narrow"));
  assert.deepEqual(prompts, [], "Asking runs nothing");
  await owner.getByRole("button", { name: "Put in composer" }).click();
  await owner.getByText("The guest asks").waitFor({ state: "detached" });
  for (const name of ["sketch.png", "tags.csv"])
    await owner.locator(".composer").getByRole("button", { name, exact: true }).waitFor();
  await shot(owner, "taken");
  await owner.locator(".composer textarea, .composer [contenteditable]").first().press("Enter");
  await guest.getByText("Reading").waitFor();
  await guest.getByText("The agent is working").waitFor();
  assert.equal(prompts.length, 1);
  assert.match(prompts[0], /sketch\.png/);
  assert.match(prompts[0], /maps,3/);
  await shot(guest, "guest-live");
  finish();
  await guest.getByText("It works now.").waitFor();

  await bar.getByRole("button", { name: "Stop sharing" }).click();
  await guest.getByText("This thread is not shared with you").waitFor();
  assert.equal(await guest.getByText("It works now.").count(), 0);
  await shot(guest, "ended");

  await access({ type: "relay", url: relay.url, key: accessKey });
  await share();
  await dialog.getByLabel("Allow files").check();
  await dialog.getByRole("button", { name: "Create link" }).click();
  await dialog.getByText("The relay link works from any network").waitFor();
  await shot(owner, "link-relay");
  const [relayLink] = (await dialog.locator("output").allInnerTexts())
    .map((text) => text.split("\n").at(-1)!.trim())
    .filter((text) => text.startsWith(relay.url));
  await dialog.getByRole("button", { name: "Done" }).click();
  const far = await open(relayLink, { width: 420, height: 860 });
  await far.getByText("It works now.").waitFor();
  assert.equal(new URL(far.url()).hash, "");
  await far.reload();
  await far.getByLabel("Message").fill("Hello from another network");
  await far
    .getByLabel("Files", { exact: true })
    .setInputFiles([{ name: "far.png", mimeType: "image/png", buffer: picture }]);
  await far.getByRole("button", { name: "Ask the owner" }).click();
  await far.getByText("Waits for the owner").waitFor();
  await shot(far, "relay-guest");
  await bar.getByText("Hello from another network").waitFor();
  await bar.getByText("far.png").waitFor();
  await access({ type: "relayOff" });
  await far.getByText("That computer does not answer. Trying again.").waitFor();
  await access({ type: "relay", url: relay.url, key: accessKey });
  await far.getByText("Shared with you to read").waitFor();
  await bar.getByRole("button", { name: "Stop sharing" }).click();
  await far.getByText("This thread is not shared with you").waitFor();
  assert.deepEqual(errors, []);
  console.log("Guest links work. Screenshots are in " + shots);
} catch (error) {
  for (const [i, page] of pages.entries()) await shot(page, "failed-" + i);
  throw error;
} finally {
  finish();
  await browser.close();
  await host.close();
  await relay.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
}
