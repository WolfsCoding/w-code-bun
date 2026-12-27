// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. With "Keep running when the window closes" on,
// closing the window leaves an icon and the agent working. A second start or a click on the icon brings
// the window back, and Quit asks before it stops the agent. The agent is a simulator, and the icon
// shows up for a moment. Screenshots go to the folder given, or artifacts/tray.
import { strict as assert } from "node:assert";
import { mkdir } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fixture } from "@w-code/testing/fixture";
import { control } from "@w-code/remote/control";
import { tip } from "@w-code/testing/ui";
import { discard, eventually, openApp } from "../nativeWindow";

const shots = resolve(process.argv[2] ?? "artifacts/tray");
await mkdir(shots, { recursive: true });
const { profile, root } = await fixture();
const tools = join(profile, "tools");
await fakeProgram(tools, "codex", "codex", "hang");
const app = await openApp(profile, { WCB_FOLDER: root, PATH: tools + delimiter + process.env.PATH });
try {
  const page = await app.page();
  await page.getByLabel("Message agent").fill("Keep working");
  await page.getByLabel("Send message").click();
  const stop = page.getByLabel("Stop").first();
  await stop.waitFor();
  const running = async () => (await control(profile, "status")).running;
  await eventually("the agent works", async () => (await running()) === 1);

  const question = () => eventually("the question", app.box);
  // Off, closing asks as before.
  app.close();
  (await question()).press("Cancel");
  await eventually("the question is gone", () => !app.box());
  assert.equal(app.tray(), undefined);

  await tip(page, "Settings").click();
  // The app speaks the language of the system.
  await page.locator('.pref-nav [data-section="Labs"]').click();
  const row = page.locator("#pref-closeToTray").getByRole("switch");
  await row.click();
  await page.screenshot({ path: join(shots, "setting.png") });
  assert.equal(await row.getAttribute("aria-checked"), "true");
  await page.keyboard.press("Escape");

  const hide = async () => {
    app.close();
    await eventually("the icon", app.tray);
    assert.equal(app.box(), undefined);
    assert.equal(await running(), 1);
  };
  const back = () => eventually("the icon is gone", () => !app.tray());
  await hide();
  assert.equal(await app.again(), 0);
  await back();
  await hide();
  app.tray()!.click();
  await back();
  await stop.waitFor();
  const quit = async () => {
    await tip(page, "Menu").click();
    await page.getByRole("menuitem", { name: "File", exact: true }).hover();
    await page.screenshot({ path: join(shots, "quit.png") });
    await page.getByRole("menuitem", { name: "Quit", exact: true }).click();
    return question();
  };
  (await quit()).press("Cancel");
  await eventually("the question is gone", () => !app.box());
  assert.equal(await running(), 1);
  (await quit()).press("Close");
  await app.ended();
  console.log("Closing leaves the agent working behind an icon. Screenshots: " + shots);
} finally {
  app.stop();
  await discard(profile);
}
