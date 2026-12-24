import { strict as assert } from "node:assert";
import { copyFile, mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { fakeAndroid } from "../../../packages/devices/fixtures/fake-android";
import { createDevices } from "../../../packages/devices/host";
import { deviceTools } from "../../../packages/devices/tools";
import { startHost } from "../../../packages/host";
import { fixture } from "../../fixtures/fixture";
import { choose, tip } from "../../fixtures/ui";

// Run after build:web, or with --native after a WCB_VERIFY_BUILD=1 build. The Android SDK is a
// stand-in, a program of our own named adb and emulator, so no real device or adb server is used.
const native = process.argv.includes("--native");
async function freePort() {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", () => done()));
  const { port } = socket.address() as { port: number };
  await new Promise((done) => socket.close(done));
  return port;
}
const { profile, root, database } = await fixture();
const sdk = join(profile, "sdk");
const exe = process.platform === "win32" ? ".exe" : "";
await mkdir(join(sdk, "platform-tools"), { recursive: true });
await mkdir(join(sdk, "emulator"));
const adb = join(sdk, "platform-tools", "adb" + exe);
const built = Bun.spawnSync([
  process.execPath,
  ...["build", "--compile", "packages/devices/fixtures/fake-android.ts", "--outfile", adb],
]);
assert.equal(built.exitCode, 0, built.stderr.toString());
await copyFile(adb, join(sdk, "emulator", "emulator" + exe));
const fake = fakeAndroid(join(profile, "android"));
const env = {
  ANDROID_HOME: sdk,
  FAKE_ANDROID: join(profile, "android"),
  ANDROID_ADB_SERVER_PORT: String(await freePort()),
};
Object.assign(process.env, env);
const sent = () => fake.log().map((command) => command.slice(1).join(" "));
async function until(what: string, check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await Bun.sleep(50);
  }
  throw Error(what + "\n" + sent().slice(-12).join("\n"));
}

let app: ReturnType<typeof Bun.spawn> | undefined;
let host: ReturnType<typeof startHost> | undefined;
let browser: Browser | undefined;
const devices = createDevices({ log: join(profile, "emulator.log") });
const jobs: { prompt: string; images?: string[] }[] = [];
try {
  if (native) {
    const port = await freePort();
    const bin = resolve("build/verify/dev-win-x64/WCodeBun-dev/bin");
    app = Bun.spawn([join(bin, "launcher.exe")], {
      cwd: bin,
      env: {
        ...process.env,
        WCB_VERIFY: "1",
        WCB_FOLDER: root,
        WCB_PROFILE: profile,
        WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --force-color-profile=srgb`,
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    const endpoint = "http://127.0.0.1:" + port;
    for (let i = 0; i < 80; i++) {
      const up = await fetch(endpoint + "/json/version").then(
        (response) => response.ok,
        () => false,
      );
      if (up) break;
      await Bun.sleep(125);
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  } else {
    host = startHost({
      root,
      database,
      assets: resolve("dist"),
      devices,
      run: async (job, emit) => {
        jobs.push(job);
        emit({ type: "text", value: "Seen." });
      },
    });
    browser = await chromium.launch();
  }
  const context = browser.contexts()[0] ?? (await browser.newContext());
  const page = native
    ? (context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 })))
    : await context.newPage();
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  if (host) {
    await page.setViewportSize({ width: 1550, height: 900 });
    await page.goto(host.url);
  }
  const shot = async (name: string) => {
    if (process.env.WCB_SHOTS_DIR)
      await page.screenshot({
        path: join(process.env.WCB_SHOTS_DIR, `devices-${name}${native ? "-native" : ""}.png`),
        animations: "disabled",
      });
  };
  await page.getByLabel("Message agent").waitFor();
  const rail = page.getByRole("navigation", { name: "Thread Tools" });
  await tip(rail, "Devices").click();

  await page.getByRole("heading", { name: "Set up devices" }).waitFor();
  assert.deepEqual(sent(), [], "Nothing ran before devices were turned on");
  await shot("setup");
  await page.getByLabel("Agents can use devices").check();
  await page.getByRole("button", { name: "Use devices" }).click();
  await page.getByText("Android 14 · Physical · Running").waitFor();
  await page.getByText("Unlock the phone and allow USB debugging, then refresh.").waitFor();
  await page.getByText("iOS simulators need a Mac with Xcode. They can't run on Windows.").waitFor();
  await shot("list");

  await page.getByLabel("Start Broken AVD").click();
  await page.getByRole("alert").filter({ hasText: "PANIC: Broken AVD system path." }).waitFor();
  await page.getByLabel("Start Pixel 9").click();
  await page.getByText("Starting Pixel 9… This can take a minute.").waitFor();
  const screen = page.getByRole("application", { name: "Screen of Pixel 9" });
  const picture = screen.locator("img");
  await picture.waitFor();

  /** Clicks at thousandths of the picture. */
  async function at(x: number, y: number) {
    const box = (await picture.boundingBox())!;
    return [box.x + (box.width * x) / 1000, box.y + (box.height * y) / 1000] as const;
  }
  await page.mouse.click(...(await at(278, 308)));
  await until("The click taps the same place on the device", () =>
    sent().some((command) => {
      const [, x, y] = /input tap (\d+) (\d+)/.exec(command) ?? [];
      return Math.abs(Number(x) - 150) < 4 && Math.abs(Number(y) - 360) < 4;
    }),
  );
  await page.keyboard.type("it's 100%sure");
  await page.keyboard.press("Backspace");
  await until(
    "Typing reaches the device in order",
    () => fake.get("emulator-5554.text") === "it's 100%sur",
  );
  await page.keyboard.press("Escape");
  await page.mouse.move(...(await at(500, 700)));
  await page.mouse.down();
  await page.mouse.move(...(await at(500, 300)), { steps: 4 });
  await page.mouse.up();
  await until("A drag swipes", () =>
    sent().some((command) => /input swipe 27\d 8\d\d 27\d 3\d\d/.test(command)),
  );
  const swipes = () => sent().filter((command) => command.includes("input swipe")).length;
  const before = swipes();
  await page.mouse.wheel(0, 120);
  await until("The wheel scrolls", () => swipes() === before + 1);
  await until("Escape goes back", () => sent().some((command) => command.endsWith("input keyevent 4")));
  await screen.dispatchEvent("keydown", { key: "ü" });
  await page.getByRole("alert").filter({ hasText: "letters without accents" }).waitFor();
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.getByRole("alert").waitFor({ state: "detached" });
  await until("Home goes home", () => sent().some((command) => command.endsWith("input keyevent 3")));

  const tools = page.getByRole("complementary", { name: "Device tools" });
  await page.getByRole("button", { name: "Tools", exact: true }).click();
  await tools.getByText("com.example.shop", { exact: true }).waitFor();
  await tools.getByRole("button", { name: "Dark" }).click();
  await tools.getByRole("button", { name: "Dark", pressed: true }).waitFor();
  await choose(tools.getByLabel("Text size"), "large");
  await tools.getByLabel("Reduce Motion").check();
  await choose(tools.getByLabel("Set location"), "Tokyo");
  await until("The location is set", () =>
    sent().some((command) => command.endsWith("emu geo fix 139.6503 35.6762")),
  );
  await tools.getByLabel("https://… or myapp://").fill("nothing://here");
  await tools.getByRole("button", { name: "Open", exact: true }).click();
  await tools.getByRole("alert").filter({ hasText: "No app on the device opens this link." }).waitFor();
  await tools.getByRole("button", { name: "Grant" }).click();
  await tools.getByRole("alert").waitFor({ state: "detached" });
  await until("The permission is granted", () =>
    sent().some((command) => command.endsWith("pm grant com.example.shop android.permission.CAMERA")),
  );
  await shot("tools");
  await tools.getByLabel("Close tools").click();

  await page.getByRole("button", { name: "Rotate device" }).click();
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>(".device-screen img");
    return !!image && image.naturalWidth > image.naturalHeight;
  });
  await page.getByRole("button", { name: "Rotate device" }).click();
  await page.waitForFunction(() => {
    const image = document.querySelector<HTMLImageElement>(".device-screen img");
    return !!image && image.naturalWidth < image.naturalHeight;
  });
  await shot("screen");

  // Hidden, the panel asks for no more pictures.
  const pictures = () => sent().filter((command) => command.endsWith("screencap -p")).length;
  await tip(rail, "Conversation").click();
  await Bun.sleep(400);
  const paused = pictures();
  await Bun.sleep(600);
  assert.equal(pictures(), paused, "A hidden panel takes no pictures");
  await tip(rail, "Devices").click();
  await until("The panel goes on when it shows", () => pictures() > paused);

  await page.getByRole("button", { name: "Float device over chat" }).click();
  const card = page.getByRole("region", { name: "Pixel 9" });
  await card.locator("img").waitFor();
  await page.getByLabel("Message agent").waitFor();
  await shot("float");
  await card.getByLabel("Open device in panel").click();
  await card.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Attach screenshot to message" }).click();
  await page.getByLabel("Message agent").waitFor();
  await page.locator(".chat-files img").waitFor();
  await shot("attached");

  if (host) {
    await page.getByLabel("Message agent").fill("What is on the screen?");
    await page.getByLabel("Send message").click();
    await page.getByText("Seen.", { exact: true }).waitFor();
    assert.equal(jobs[0].images?.length, 1);

    // An agent opens a phone in this thread and uses it while the user watches.
    const [thread] = Object.keys(devices.state().open);
    const call = (name: string, args: Record<string, unknown>) =>
      deviceTools(devices)
        .find((tool) => tool.name === name)!
        .run(args, { thread }, new AbortController().signal);
    const device = "phone:R58M12ABC";
    await call("device_open", { device });
    const watched = page.getByRole("region", { name: "SM-S911B" });
    await watched.locator("img").waitFor();
    await call("device_act", { device, action: "type", text: "from the agent" });
    assert.equal(fake.get("R58M12ABC.text"), "from the agent");
    await shot("agent");
    await watched.getByLabel("Hide device").click();
    await watched.waitFor({ state: "detached" });
    await tip(rail, "Devices").click();
    await page.getByRole("application", { name: "Screen of SM-S911B" }).locator("img").waitFor();
    assert.equal(await page.getByRole("button", { name: "Power off" }).count(), 0);
    await page.getByRole("button", { name: "All devices" }).click();

    await page.getByLabel("Stop Pixel 9").click();
    await page.getByLabel("Start Pixel 9").click();
    await picture.waitFor();
    await page.getByRole("button", { name: "Power off" }).click();
    await page.getByLabel("Start Pixel 9").waitFor();
    await page.getByLabel("Start Pixel 9").click();
    await picture.waitFor();

    await page.getByLabel("Settings", { exact: true }).click();
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: "Devices", exact: true }).click();
    await dialog.getByRole("switch", { name: "Agents can use devices" }).waitFor();
    await shot("settings");
    await dialog.getByRole("switch", { name: "Use devices", exact: true }).click();
    await dialog.getByRole("switch", { name: "Agents can use devices" }).waitFor({ state: "detached" });
    await until("Turned off, the emulator stops", () => !fake.get("running"));
    await until("Turned off, the adb server stops", () => sent().includes("kill-server"));
  } else {
    // The emulator has no window, so it must not outlive the app.
    await page.locator('[data-window-action="close"]').click();
    await until("The emulator stops when the window closes", () => !fake.get("running"));
    await until("The adb server stops when the window closes", () => sent().includes("kill-server"));
  }
  assert.deepEqual(errors, []);
  console.log("Devices work" + (native ? " in the desktop window" : ""));
} catch (error) {
  const panel = browser?.contexts()[0]?.pages()[0]?.locator(".pane.right");
  console.error(await panel?.innerText({ timeout: 500 }).catch(String), sent().slice(-8));
  throw error;
} finally {
  // The stand-in emulator ends once this is empty.
  fake.set("running", "");
  await browser?.close().catch(() => {});
  await host?.close();
  if (app) {
    Bun.spawnSync(["taskkill", "/PID", String(app.pid), "/T", "/F"]);
    await app.exited;
  }
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
}
process.exit(0);
