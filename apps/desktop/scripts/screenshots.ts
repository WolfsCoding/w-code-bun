import { chromium, type Browser } from "playwright";
import { join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { createServer } from "node:net";
import { repoPath } from "@w-code/testing/repo";

const { profile, root, database } = await fixture();
const native = process.argv.includes("--native");
const bin = resolve(
  import.meta.dir,
  process.env.WCB_VERIFY_BUILD === "1" ? "../build/verify" : "../build",
  "dev-win-x64/WCodeBun-dev/bin",
);
let app: ReturnType<typeof Bun.spawn> | undefined;
let browser: Browser | undefined;
let host: ReturnType<typeof startHost> | undefined;
try {
  if (native) {
    const socket = createServer();
    await new Promise<void>((r) => socket.listen(0, "127.0.0.1", () => r()));
    const { port } = socket.address() as { port: number };
    socket.close();
    app = Bun.spawn([join(bin, "launcher.exe")], {
      cwd: bin,
      env: {
        ...process.env,
        WCB_VERIFY: "1",
        WCB_FOLDER: root,
        WCB_PROFILE: profile,
        WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
        // Without the sRGB profile a capture carries the display's colour shift.
        WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port} --force-color-profile=srgb`,
      },
      stdout: "inherit",
      stderr: "inherit",
    });
    const endpoint = "http://127.0.0.1:" + port;
    for (let i = 0; i < 80; i++) {
      if (
        await fetch(endpoint + "/json/version").then(
          (r) => r.ok,
          () => false,
        )
      )
        break;
      if (app.exitCode !== null) throw Error("Electrobun exited with " + app.exitCode);
      await Bun.sleep(125);
    }
    browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  } else {
    host = startHost({ root, database, assets: repoPath("dist") });
    browser = await chromium.launch();
  }
  const context = browser.contexts()[0] || (await browser.newContext());
  const page = native
    ? (context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 })))
    : await context.newPage();
  page.setDefaultTimeout(7500);
  const pageErrors: Error[] = [];
  page.on("pageerror", (error) => {
    console.error(error.message);
    pageErrors.push(error);
  });
  page.on("console", (m) => {
    if (m.type() === "error") console.error(m.text().split("#")[0]);
  });
  await page.setViewportSize({ width: 1550, height: 824 });
  if (!native) await page.goto(host!.url);
  await page
    .getByRole("textbox", { name: /Code editor/ })
    .first()
    .waitFor({ timeout: 4000 })
    .catch(async (e) => {
      console.log(await page.locator("body").innerText());
      throw e;
    });
  await page.keyboard.press("Control+g");
  await page.getByRole("textbox", { name: "Go to line" }).pressSequentially("14:15");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.fonts.ready);
  await page.waitForTimeout(350);
  const screenshot = async (name: string) =>
    page.screenshot({
      path: join(process.env.WCB_SHOTS_DIR || repoPath("docs"), name + ".png"),
      animations: "disabled",
      timeout: 6000,
    });
  await screenshot(native ? "desktop" : "workbench");
  if (native) {
    // Capture focus and the enabled send action without invoking the provider.
    const draft = page.getByLabel("Message agent");
    await draft.fill("Can you add a test for mixed-case tags?");
    if (await page.getByLabel("Send message").isEnabled()) {
      await page.locator(".thread:not(.current)").first().hover();
      await screenshot("composer");
    }
    await draft.fill("");
  }
  if (native) {
    await page.getByRole("textbox", { name: /Code editor/ }).click();
    await page.keyboard.press("Control+Home");
    const before = await Bun.file(join(root, "src/search.ts")).text();
    await page.keyboard.insertText("// save test");
    await page.locator(".dot").waitFor();
    await page.keyboard.press("Control+s");
    await page.locator(".dot").waitFor({ state: "detached" });
    if (!(await Bun.file(join(root, "src/search.ts")).text()).startsWith("// save test"))
      throw Error("Native save did not reach disk");
    for (let i = 0; i < 5; i++) await page.keyboard.press("Control+z");
    await page.keyboard.press("Control+s");
    await page.locator(".dot").waitFor({ state: "detached" });
    if ((await Bun.file(join(root, "src/search.ts")).text()) !== before)
      throw Error("Undo failed to restore the fixture");
    await page.keyboard.press("Control+g");
    await page.getByRole("textbox", { name: "Go to line" }).pressSequentially("14:15");
    await page.keyboard.press("Enter");
  }
  await page.keyboard.press("Control+Shift+x");
  await page.getByText("Install", { exact: true }).nth(1).click();
  await page.getByText("Uninstall", { exact: true }).waitFor();
  if (native) await screenshot("extensions");
  await tip(page, "Explorer").click();
  await page.locator('[data-item-path="src/"][aria-expanded="true"]').first().waitFor();
  await page.locator(".panel-body").getByText("project.ts").click();
  await page.locator(".we-source").getByText("interface", { exact: true }).first().waitFor();
  if (native) await screenshot("explorer");
  if (native) {
    // Let WebView2 paint the new document without clicking or moving focus.
    for (let i = 0; i < 3; i++) {
      await page.reload({ waitUntil: "domcontentloaded" });
      await page
        .getByRole("textbox", { name: /Code editor/ })
        .first()
        .waitFor();
      await page.evaluate(async () => {
        await document.fonts.ready;
        await new Promise((resolve) => requestAnimationFrame(() => requestAnimationFrame(resolve)));
      });
      await page.keyboard.press("Control+Shift+p");
      const palette = page.getByRole("combobox");
      await palette.waitFor();
      await page.keyboard.press("Escape");
      await palette.waitFor({ state: "hidden" });
    }
    console.log("WebView2 Ctrl+P opened the palette after three reloads without a click.");
  }
  if (pageErrors.length) throw new AggregateError(pageErrors, "Unhandled workbench errors");
  console.log(
    "Verified",
    native ? "Electrobun WebView2" : "Chromium",
    "editor, store and file explorer",
  );
  if (native)
    await page
      .locator("[data-window-action=close]")
      .click({ timeout: 1500 })
      .catch(() => {});
} finally {
  await browser?.close().catch(() => {});
  host?.close();
  if (app) {
    await Promise.race([app.exited, Bun.sleep(1800)]);
    if (app.exitCode === null) Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
  }
  if (native) await Bun.sleep(1200);
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 }).catch(() =>
    console.warn("Temporary profile still locked", profile),
  );
}
