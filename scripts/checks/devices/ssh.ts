import { strict as assert } from "node:assert";
import { rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { fakeAndroid } from "../../../packages/devices/fixtures/fake-android";
import { fakeStudio } from "../../../packages/devices/fixtures/fake-ssh";
import { createDevices } from "../../../packages/devices/host";
import { sshMachine } from "../../../packages/devices/ssh";
import { startHost } from "../../../packages/host";
import { fixture } from "../../fixtures/fixture";
import { standInAgents } from "../../fixtures/standInAgents";
import { tip } from "../../fixtures/ui";

// Run after build:web. Devices of another machine: added in Settings, tested, listed and used.
// ssh is a stand-in that runs the commands in the sh of this computer, so nothing is reached.
const { profile, root, database } = await fixture();
await standInAgents(profile);
const studio = await fakeStudio(profile);
const fake = fakeAndroid(join(profile, "android"));
const devices = createDevices({
  log: join(profile, "emulator.log"),
  scrcpy: resolve("dist/scrcpy-server"),
  env: { PATH: "" },
  reach: (id) => sshMachine(id, studio.ssh),
  interval: 100,
});
const host = startHost({ root, database, assets: resolve("dist"), devices, run: async () => {} });
async function until(what: string, check: () => boolean) {
  for (let i = 0; i < 160; i++) {
    if (check()) return;
    await Bun.sleep(50);
  }
  throw Error(what + "\n" + fake.log().slice(-12).join("\n"));
}
let browser: Browser | undefined;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(15000);
  await page.goto(host.url);
  const shot = async (name: string) => {
    if (process.env.WCB_SHOTS_DIR)
      await page.screenshot({
        path: join(process.env.WCB_SHOTS_DIR, `ssh-${name}.png`),
        animations: "disabled",
      });
  };
  const rail = page.getByRole("navigation", { name: "Thread Tools" });
  await tip(rail, "Devices").click();
  await page.getByRole("button", { name: "Use devices" }).click();
  await page.getByText("Android tools were not found").waitFor();

  const dialog = page.getByRole("dialog", { name: "Settings" });
  const settings = async () => {
    await page.getByLabel("Settings", { exact: true }).click();
    await dialog.getByRole("button", { name: "Devices", exact: true }).click();
  };
  await settings();
  const fresh = dialog.getByRole("group", { name: "New machine" });
  await dialog.getByRole("button", { name: "Add machine" }).click();
  await fresh.getByLabel("SSH address").fill("-oProxyCommand=calc");
  await fresh.getByLabel("SSH address").press("Enter");
  await dialog.getByText("Type an SSH address, such as").waitFor();
  assert.deepEqual(await studio.logins(), [], "A wrong address never gets to ssh");
  await fresh.getByLabel("SSH address").fill("stranger@studio");
  await fresh.getByLabel("SSH address").press("Enter");
  const stranger = dialog.getByRole("group", { name: "stranger@studio" });
  await stranger.getByRole("button", { name: "Test connection" }).click();
  await stranger.getByRole("alert").filter({ hasText: "did not accept your SSH login" }).waitFor();
  await dialog.getByRole("button", { name: "Add machine" }).click();
  await fresh.getByLabel("Machine name").fill("Studio");
  await fresh.getByLabel("Machine name").press("Enter");
  const added = dialog.getByRole("group", { name: "Studio", exact: true });
  await added.getByLabel("SSH address").fill("ada@studio");
  await added.getByLabel("SSH address").press("Enter");
  await added.getByRole("button", { name: "Test connection" }).click();
  await added
    .getByRole("status")
    .filter({ hasText: "Connected. It has Android tools and the Android Emulator." })
    .waitFor();
  await shot("settings");
  await page.setViewportSize({ width: 700, height: 800 });
  await shot("settings-narrow");
  await page.setViewportSize({ width: 1550, height: 900 });
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  // The added machine is looked at without another click.
  const list = page.getByRole("region", { name: "Devices on Studio" });
  await list.getByText("Android 14 · Physical · Running").waitFor();
  await page
    .getByRole("region", { name: "Devices on stranger@studio" })
    .getByText("did not accept your SSH login")
    .waitFor();
  await shot("list");
  await page.getByLabel("Start Pixel 9 on Studio").click();
  await page.getByText("Starting Pixel 9…").waitFor();
  const picture = page.getByRole("application", { name: "Screen of Pixel 9" }).locator("canvas");
  await picture.waitFor();
  const screencaps = () => fake.log().filter((command) => command.includes("screencap")).length;
  assert.equal(screencaps(), 0, "The screen comes as live video");
  await picture.click();
  await page.keyboard.type("it's 100%");
  await page.keyboard.insertText(" 日本 👍");
  await until("Typing arrives", () => fake.get("emulator-5554.text") === "it's 100% 日本 👍");
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  const tools = page.getByRole("complementary", { name: "Device tools" });
  await tools.getByText("com.example.shop", { exact: true }).waitFor();
  await tools.getByRole("button", { name: "Dark" }).click();
  await until("A setting changes", () => fake.get("emulator-5554.night") === "yes");
  await tools.getByLabel("Close tools").click();
  await shot("screen");
  await page.evaluate(() =>
    fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { mode: "light" }]),
    }).then(() => {}),
  );
  await page.reload();
  await tip(rail, "Devices").click();
  await picture.waitFor();
  await page.getByLabel("Open another device").click();
  await list.getByLabel("Stop Pixel 9 on Studio").waitFor();
  await shot("list-light");

  // Removed in Settings, the machine and its emulator are let go.
  await settings();
  await dialog.getByLabel("Remove Studio").click();
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await until("The emulator W Code started stops", () => !fake.get("running"));
  await until("So does the adb server", () =>
    fake.log().some((command) => command[1] === "kill-server"),
  );
  assert.equal(await page.getByRole("tab", { name: "Pixel 9" }).count(), 0);
  assert.deepEqual(errors, []);
  console.log("Devices on another machine work");
} finally {
  fake.set("running", "");
  await browser?.close().catch(() => {});
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
}
process.exit(0);
