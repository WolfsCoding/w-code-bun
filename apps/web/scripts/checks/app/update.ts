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
const changes = [
  {
    version: "0.2.0",
    commits: [
      { hash: "9f8e9422", subject: "Shorten GPT model labels in the composer" },
      { hash: "b7d25282", subject: "Check types in seconds and run test files in parallel" },
    ],
  },
  {
    version: "0.1.1",
    commits: [
      { hash: "5e4e8a82", subject: "Center the new thread picker and fade scrollable menu edges" },
    ],
  },
  { version: "0.1.0", commits: [{ hash: "6206dee7", subject: "Already installed" }] },
];
const release = {
  ...app,
  changes,
  version: "0.2.0",
  hash: "abc",
  tarSha256: "f".repeat(64),
  tarSize: 12,
};
let signed = signRelease(
  { ...release, version: "0.1.0" },
  pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString(),
);
const nightly = { ...release, channel: "canary", downloads: "https://example.test/nightly" };
let published = false;
let opened: string | undefined;
const feed = Bun.serve({
  hostname: "127.0.0.1",
  port: 0,
  fetch: (request) =>
    new URL(request.url).pathname === "/" + releaseFile(app)
      ? Response.json(signed)
      : published && new URL(request.url).pathname === "/" + releaseFile(nightly)
        ? Response.json(
            signRelease(nightly, pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString()),
          )
        : new Response(null, { status: 404 }),
});
const download = Promise.withResolvers<void>();
let staged: typeof release | undefined;
let installed = 0;
const restart = Promise.withResolvers<void>();
const updates = createUpdater({
  installed: { ...app, version: "0.1.0" },
  feed: feed.url.origin,
  publicKey: pair.publicKey.export({ format: "der", type: "spki" }).toString("base64"),
  record: join(used.profile, "update.json"),
  running: () => host.running,
  native: {
    check: async () => release,
    downloadPercent: () => 37,
    async download() {
      await download.promise;
      staged = release;
    },
    staged: () => staged,
    discard: () => (staged = undefined),
    async apply() {
      installed++;
      await restart.promise;
      throw Error("Simulated restart finished.");
    },
  },
});
const agent = Promise.withResolvers<void>();
const options = { ...used, assets: repoPath("dist"), run: () => agent.promise };
let command: string | undefined;
let host = startHost({
  ...options,
  updates,
  openExternal: (url) => {
    opened = url;
  },
  cliCommand: async (action) => {
    if (action === "install") command = "test/bin/w-code";
    if (action === "remove") command = undefined;
    return { installedPath: command, onPath: true };
  },
});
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
  const notice = page.getByRole("dialog", { name: "Update release notes" });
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
  await row.getByText("Current version of the application.").waitFor();
  const cli = settings.locator("#pref-cli-command");
  await cli.getByRole("button", { name: "Install" }).click();
  await cli.getByText("Installed at test/bin/w-code.", { exact: false }).waitFor();
  await cli.getByRole("button", { name: "Remove" }).click();
  await cli.getByRole("button", { name: "Install" }).waitFor();
  await shot("about-desktop");
  await settings.locator("#pref-update-track button").click();
  await settings.getByRole("option", { name: "Nightly" }).click();
  const track = page.getByRole("alertdialog", { name: "Switch to Nightly?" });
  await track.getByText("The update server answered with 404.").waitFor();
  await track.getByRole("button", { name: "Cancel" }).click();
  published = true;
  await settings.locator("#pref-update-track button").click();
  await settings.getByRole("option", { name: "Nightly" }).click();
  await track.getByRole("button", { name: "Switch to Nightly" }).click();
  await row.getByRole("link", { name: "Open downloads" }).waitFor();
  assert.equal(opened, nightly.downloads);
  await settings.locator("#pref-update-track .wc-select").click();
  await settings.getByRole("option", { name: "Stable" }).click();
  await page
    .getByRole("alertdialog", { name: "Switch to Stable?" })
    .getByRole("button", { name: "Switch to Stable" })
    .click();
  await row.getByText("Current version of the application.").waitFor();
  await row.getByRole("button", { name: "Check for Updates" }).click();
  await row.getByRole("button", { name: "Up to Date" }).waitFor();

  // A forged release is named as such and never downloaded.
  const old = signed;
  signed = { ...old, release: old.release.replace("0.1.0", "0.2.0") };
  await row.getByRole("button", { name: "Up to Date" }).click();
  await row.getByText("The update is not signed by the publisher of this app.").waitFor();

  signed = signRelease(release, pair.privateKey.export({ format: "pem", type: "pkcs8" }).toString());
  await row.getByRole("button", { name: "Check for Updates" }).click();
  await row.getByText("Update available.").waitFor();
  assert.equal(staged, undefined);
  await page.keyboard.press("Escape");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  const icon = page
    .locator("#thread-sidebar")
    .getByRole("button", { name: "Update 0.2.0 ready to download" });
  await icon.hover();
  await notice.waitFor();
  assert.deepEqual(await notice.getByRole("heading").allTextContents(), [
    "What's changed",
    "Changes in 0.1.1",
  ]);
  assert.deepEqual(
    await notice.locator("section").first().locator("li").allTextContents(),
    changes[0].commits.map((c) => c.subject),
  );
  assert.equal(
    await notice.getByRole("link").last().getAttribute("href"),
    "https://github.com/WolfsCoding/w-code-bun/releases/tag/v0.1.1",
  );
  await notice.locator("section").last().getByText(changes[1].commits[0].subject).waitFor();
  await shot("update-available");
  await icon.click();
  await notice.getByText("Downloading update (37%)").waitFor();
  await shot("update-progress");
  await page.keyboard.press("Escape");
  await about();
  await row.getByRole("button", { name: "Installing…" }).waitFor();
  assert(await row.getByRole("button", { name: "Installing…" }).isDisabled());
  download.resolve();
  await row.getByRole("button", { name: "Restart now" }).click();
  await page
    .getByRole("alertdialog", { name: "Restart to apply update?" })
    .getByRole("button", { name: "Cancel" })
    .click();
  assert.equal(installed, 0);
  await shot("update-about");
  await page.keyboard.press("Escape");

  // An agent that works holds the restart, in the notice and in the host.
  await page.getByLabel("Message agent").fill("Say hello");
  await page.getByLabel("Message agent").press("Enter");
  await agents(1);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  const readyIcon = page.getByRole("button", { name: /Update 0.2.0 downloaded/ });
  await page.mouse.move(650, 450);
  await readyIcon.hover();
  await notice.getByText("1 agent is working. The update waits until it is done.").waitFor();
  assert(await readyIcon.isDisabled());
  await assert.rejects(updates.install(), /An agent is working/);
  assert.equal(installed, 0);
  await shot("update-waits");
  agent.resolve();
  await agents(0);
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await page.locator(".update-icon[aria-disabled=false]").waitFor();
  await shot("update-ready");
  await readyIcon.click();
  const confirm = page.getByRole("alertdialog", { name: "Install update 0.2.0 and restart W Code?" });
  await confirm.getByText("Changes in 0.1.1").waitFor();
  await shot("update-restart");
  await confirm.getByRole("button", { name: "Restart now" }).click();
  await page.getByRole("button", { name: "Restarting…" }).waitFor();
  assert.equal(installed, 1);
  restart.resolve();
  await page.goto("about:blank");
  await host.close();

  // A copy without a feed says so and shows no notice.
  host = startHost(options);
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  await about();
  await row.getByText("Current version of the application.").waitFor();
  assert.equal(await row.getByRole("button", { name: "Check for Updates" }).count(), 0);
  await page.evaluate(() => {
    Object.defineProperty(navigator, "clipboard", {
      value: {
        writeText: async (text: string) => {
          document.body.dataset.copied = text;
        },
      },
    });
  });
  await row.getByRole("button", { name: "Copy version 0.1.0" }).click();
  assert.equal(await page.evaluate(() => document.body.dataset.copied), "0.1.0");
  await page.setViewportSize({ width: 540, height: 780 });
  await shot("about-narrow");
  for (const name of ["iPhone and iPad", "Android"]) {
    await settings.getByRole("button", { name }).click();
    await settings.locator(".about-store img").waitFor();
    assert(
      await settings
        .locator(".about-store img")
        .evaluate((image: HTMLImageElement) => image.naturalWidth > 0),
    );
    await shot("about-" + name);
    const setup = settings.getByRole("button", { name: "Open setup guide" });
    if (await setup.count()) {
      await setup.click();
      const guide = page.getByRole("dialog", { name: "Mobile setup guide" });
      await guide.getByText(name === "Android" ? /expo run:android/ : /expo run:ios/).waitFor();
      await guide.getByRole("button", { name: "Close" }).click();
    } else await page.keyboard.press("Escape");
  }
  await settings.getByRole("button", { name: "View policy" }).click();
  await settings.getByText("Telemetry destination").waitFor();
  await settings.locator(".pref-crumb").getByRole("button", { name: "About" }).click();
  await settings.getByRole("button", { name: "View licenses" }).click();
  await settings.getByRole("button", { name: "Search open-source licenses" }).click();
  await settings.getByPlaceholder("Search licenses").fill("t3 code");
  await settings.locator("summary").getByText("T3 Code").click();
  await settings.locator(".pref-licenses pre").filter({ hasText: "MIT License" }).waitFor();
  assert.equal(await settings.locator("#pref-autoUpdate").count(), 0);
  assert.equal(await notice.count(), 0);
  assert.deepEqual(errors, []);
  await page.goto("about:blank");
  await host.close();
  host = startHost({
    ...options,
    updates,
    chooseFolder: async () => undefined,
    policy: {
      organization: "Orbit Labs",
      supportUrl: "https://example.test/help",
      settings: {},
      limits: { updates: false },
    },
  });
  await page.setViewportSize({ width: 1250, height: 840 });
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  await about();
  await row.getByText("Managed by Orbit Labs").waitFor();
  assert(await row.getByRole("button", { name: "Check for Updates" }).isDisabled());
  assert.equal(
    await settings.getByRole("link", { name: "Get help" }).getAttribute("href"),
    "https://example.test/help",
  );
  await shot("about-managed");
  assert.deepEqual(errors, []);
  console.log("Updates work.");
} finally {
  agent.resolve();
  restart.resolve();
  download.resolve();
  await browser.close();
  await host.close();
  feed.stop(true);
  await rm(used.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
