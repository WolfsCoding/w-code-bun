import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Browser } from "playwright";
import { fakeMac } from "@w-code/devices/fixtures/fake-mac";
import { createDevices } from "@w-code/devices/host";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { standInAgents } from "@w-code/testing/standInAgents";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Xcode's tools and serve-sim are stand-ins, so this runs without a Mac.
const { profile, root, database } = await fixture();
await standInAgents(profile);
const mac = fakeMac();
const tools = join(profile, "mac");
await mkdir(tools);
const devices = createDevices({
  log: join(profile, "emulator.log"),
  env: { PATH: tools },
  platform: "darwin",
  machine: mac.machine,
  interval: 50,
});
const host = startHost({ root, database, assets: repoPath("dist"), devices, run: async () => {} });
async function until(what: string, check: () => boolean) {
  for (let i = 0; i < 100; i++) {
    if (check()) return;
    await Bun.sleep(50);
  }
  throw Error(`${what}\n${mac.inputs.join("\n")}\n${JSON.stringify(mac.text)}`);
}
let browser: Browser | undefined;
try {
  browser = await chromium.launch();
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(host.url);
  const shot = async (name: string) => {
    if (process.env.WCB_SHOTS_DIR)
      await page.screenshot({
        path: join(process.env.WCB_SHOTS_DIR, `simulator-${name}.png`),
        animations: "disabled",
      });
  };
  const rail = page.getByRole("navigation", { name: "Thread Tools" });
  await tip(rail, "Devices").click();
  await page.getByRole("button", { name: "Use devices" }).click();

  // Without serve-sim a simulator can be watched, and the list says what is missing.
  await page.getByText("npm install -g serve-sim").waitFor();
  await shot("missing");
  await page.getByLabel("Start iPhone 17").click();
  const screen = page.getByRole("application", { name: "Screen of iPhone 17" });
  const picture = screen.locator("canvas");
  await picture.waitFor();
  assert.equal(await page.getByRole("button", { name: "Home", exact: true }).count(), 0);
  assert.equal(await page.getByLabel("Type on iPhone 17").count(), 0);
  await page.getByLabel("Close iPhone 17").click();
  await Bun.write(join(tools, process.platform === "win32" ? "serve-sim.exe" : "serve-sim"), "", {
    mode: 0o755,
  });
  await page.getByRole("button", { name: "Refresh devices" }).click();
  await page.getByText("npm install -g serve-sim").waitFor({ state: "detached" });
  await page.getByLabel("Open iPhone 17").click();
  await picture.waitFor();
  await until("The simulator is filmed", () => mac.films() > 0);

  async function at(x: number, y: number) {
    const box = (await picture.boundingBox())!;
    return [box.x + (box.width * x) / 1000, box.y + (box.height * y) / 1000] as const;
  }
  /** Waits until the picture has this color there. */
  const colored = (x: number, y: number, color: "red" | "blue") =>
    page.waitForFunction(
      ([x, y, color]) => {
        const canvas = document.querySelector<HTMLCanvasElement>(".device-screen canvas");
        if (!canvas) return false;
        const [left, top] = [(canvas.width * x) / 1000, (canvas.height * y) / 1000];
        const [r, , b] = canvas.getContext("2d")!.getImageData(left, top, 1, 1).data;
        return color === "red" ? r > 200 && b < 100 : b > 200 && r < 100;
      },
      [x, y, color] as const,
    );
  await colored(500, 20, "blue");
  await page.mouse.move(...(await at(500, 700)));
  await page.mouse.down();
  await colored(500, 700, "red");
  await page.mouse.move(...(await at(300, 400)), { steps: 4 });
  await colored(300, 400, "red");
  assert.ok(!mac.inputs.some((input) => input.startsWith("end")), "The finger is still down");
  await page.mouse.up();
  await until("The finger leaves", () => mac.inputs.at(-1)!.startsWith("end 0.30 0.40"));
  await page.keyboard.type("It's 1. Ok");
  await page.keyboard.press("Backspace");
  await page.keyboard.insertText("ß 日本 👍🏽");
  await page.keyboard.press("Enter");
  await until("Typing arrives in order", () => mac.text === "It's 1. Oß 日本 👍🏽\n");
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await until("Home goes home", () => mac.inputs.at(-1) === "button home");
  assert.equal(await page.getByRole("button", { name: "Recents" }).count(), 0);
  await shot("portrait");

  // The video stays as the display is built, so the page turns it upright.
  await page.getByRole("button", { name: "Rotate device" }).click();
  await page.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".device-screen canvas")!;
    return canvas.width > canvas.height;
  });
  await colored(500, 60, "blue");
  await page.mouse.move(...(await at(800, 700)));
  await page.mouse.down();
  await colored(800, 700, "red");
  await shot("landscape");
  await page.mouse.up();
  await page.setViewportSize({ width: 900, height: 700 });
  await shot("narrow");
  await page.setViewportSize({ width: 1550, height: 900 });

  mac.refuse = "The simulator is locked.";
  await page.getByRole("button", { name: "Home", exact: true }).click();
  await page.getByRole("alert").filter({ hasText: "The simulator is locked." }).waitFor();
  await page.getByRole("button", { name: "Rotate device" }).click();
  await colored(500, 20, "blue");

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
  await colored(500, 20, "blue");
  await shot("light");
  await page.getByRole("button", { name: "Power off" }).click();
  await page.getByLabel("Start iPhone 17").waitFor();
  assert.equal(mac.state, "Shutdown");

  await page.getByLabel("Start iPhone 17").click();
  await colored(500, 20, "blue");
  assert.deepEqual(errors, []);
  await host.close();
  assert.ok(mac.commands.includes("serve-sim --kill A-1"), "serve-sim ends with W Code");
  assert.equal(mac.state, "Shutdown", "The simulator ends with W Code");
  console.log("iOS simulators work");
} finally {
  await browser?.close().catch(() => {});
  await host.close();
  mac.end();
  await rm(profile, { recursive: true, force: true, maxRetries: 20, retryDelay: 200 }).catch(() => {});
}
process.exit(0);
