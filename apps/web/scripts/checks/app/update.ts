// Run after build:web. A signed release from a loopback feed is found, downloaded and offered. The
// restart waits for a working agent. Nothing is installed: the app shell's part is a stand-in,
// and apps/desktop/scripts/checks/update-native.ts proves the real one. WCB_UPDATE_SHOTS=<folder> saves screenshots.
import { strict as assert } from "node:assert";
import { generateKeyPairSync } from "node:crypto";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { createUpdater } from "@w-code/update";
import { releaseFile, signRelease } from "@w-code/update/release";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const used = await fixture();
const pair = generateKeyPairSync("ed25519");
const app = { identifier: "test.app", channel: "stable", platform: "win", arch: "x64" };
const release = { ...app, version: "0.2.0", hash: "abc", tarSha256: "f".repeat(64), tarSize: 12 };
let signed = signRelease(
  { ...release, version: "0.1.0" },
  pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
);
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) =>
    new URL(request.url).pathname === "/" + releaseFile(app)
      ? Response.json(signed)
      : new Response(null, { status: 404 }),
});
const download = Promise.withResolvers<void>();
let staged: typeof release | undefined;
let installed = 0;
const updates = createUpdater({
  installed: { ...app, version: "0.1.0" },
  feed: feed.url.origin,
  publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  record: join(used.profile, "update.json"),
  running: () => host.running,
  native: {
    check: async () => release,
    async download() {
      await download.promise;
      staged = release;
    },
    staged: () => staged,
    discard: () => (staged = undefined),
    apply() {
      installed++;
      return new Promise(() => {});
    },
  },
});
const agent = Promise.withResolvers<void>();
const options = { ...used, assets: repoPath("dist"), run: () => agent.promise };
let host = startHost({ ...options, updates });
const browser = await chromium.launch();
const shots = process.env.WCB_UPDATE_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const settings = page.getByRole("dialog", { name: "Settings" });
  const row = settings.locator("#pref-update");
  const notice = page.getByRole("region", { name: "Update" });
  const about = async () => {
    await page.keyboard.press("Control+,");
    await settings.getByRole("button", { name: "About", exact: true }).click();
  };

  const agents = async (count: number) => {
    for (let i = 0; i < 100 && host.running !== count; i++) await page.waitForTimeout(50);
    assert.equal(host.running, count);
  };

  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  await about();
  await row.getByText("Not checked yet.").waitFor();
  await row.getByRole("button", { name: "Check now" }).click();
  await row.getByText("This is the newest version.").waitFor();

  // A forged release is named as such and never downloaded.
  const old = signed;
  signed = { ...old, release: old.release.replace("0.1.0", "0.2.0") };
  await row.getByRole("button", { name: "Check now" }).click();
  await row.getByText("The update is not signed by the publisher of this app.").waitFor();

  signed = signRelease(release, pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  await row.getByRole("button", { name: "Check now" }).click();
  await row.getByText("Downloading version 0.2.0…").waitFor();
  assert(await row.getByRole("button", { name: "Check now" }).isDisabled());
  download.resolve();
  await row.getByText("Version 0.2.0 is ready.").waitFor();
  await shot("update-about");
  await page.keyboard.press("Escape");

  // An agent that works holds the restart, in the notice and in the host.
  await page.getByLabel("Message agent").fill("Say hello");
  await page.getByLabel("Message agent").press("Enter");
  await agents(1);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await notice.getByText("1 agent is working. The update waits until it is done.").waitFor();
  assert(await notice.getByRole("button", { name: "Restart now" }).isDisabled());
  await assert.rejects(updates.install(), /An agent is working/);
  assert.equal(installed, 0);
  await shot("update-waits");
  agent.resolve();
  await agents(0);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await notice.getByText("It installs when you restart the app.").waitFor();
  await shot("update-ready");
  await notice.getByRole("button", { name: "Restart now" }).click();
  await notice.getByText("Restarting…").waitFor();
  assert.equal(installed, 1);
  await host.close();

  // A copy without a feed says so and shows no notice.
  host = startHost(options);
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  await about();
  await row.getByText("This copy of W Code does not update itself.").waitFor();
  assert.equal(await settings.locator("#pref-autoUpdate").count(), 0);
  assert.equal(await notice.count(), 0);
  assert.deepEqual(errors, []);
  console.log("Updates work.");
} finally {
  agent.resolve();
  download.resolve();
  await browser.close();
  await host.close();
  feed.stop(true);
  await rm(used.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
