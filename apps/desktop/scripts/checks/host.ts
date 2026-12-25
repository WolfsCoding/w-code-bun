// Run on Windows after `WCB_VERIFY_BUILD=1 bun run build`. The packaged `w-code` command and the
// desktop app on one throwaway profile: the app opens its window on a host that runs already, and
// a waiting host takes over once the app closes. Installs no service. Screenshots go to the
// folder given, or artifacts/host.
import { strict as assert } from "node:assert";
import { mkdir, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join, resolve } from "node:path";
import { chromium, type Browser } from "playwright";
import { startHost } from "@w-code/server";
import { control } from "@w-code/remote/control";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/host");
await mkdir(shots, { recursive: true });
const project = await fixture();
const profile = await realpath(project.profile);
const root = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev");
const bin = join(root, "bin");
const command = [join(bin, "bun.exe"), join(root, "Resources/app/web/cli/main.js")];
const run = (...args: string[]) =>
  Bun.spawn([...command, ...args, "--profile", profile], { stdout: "pipe", stderr: "inherit" });
async function cli(...args: string[]) {
  const child = run(...args);
  const out = await new Response(child.stdout).text();
  assert.equal(await child.exited, 0, out);
  return out;
}
const kind = async () => (await control(profile, "status").catch(() => undefined))?.kind;
async function until(what: string, find: () => Promise<boolean>) {
  for (let i = 0; i < 100; i++) {
    if (await find()) return;
    await Bun.sleep(150);
  }
  throw Error("Timed out: " + what);
}

const open: { stop: () => Promise<void> }[] = [];
async function openApp() {
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const { port } = socket.address() as { port: number };
  socket.close();
  const app = Bun.spawn([join(bin, "launcher.exe")], {
    cwd: bin,
    env: {
      ...process.env,
      WCB_VERIFY: "1",
      WCB_FOLDER: project.root,
      WCB_PROFILE: profile,
      WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview-" + port),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
    },
    stdout: "inherit",
    stderr: "inherit",
  });
  const self = {
    async stop() {
      if (app.exitCode === null) Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
      await app.exited;
    },
  };
  open.push(self);
  let browser: Browser | undefined;
  for (let i = 0; i < 80 && !browser; i++) {
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined);
    if (!browser) await Bun.sleep(125);
  }
  assert(browser, "WebView2 did not start");
  const context = browser.contexts()[0];
  const page = context.pages()[0] ?? (await context.waitForEvent("page"));
  page.setDefaultTimeout(10_000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.getByText("Improve project search").first().waitFor();
  return { ...self, page, errors };
}

const there = await fixture();
const other = startHost({
  database: there.database,
  assets: repoPath("dist"),
  run: async () => {},
  remote: {
    profile: there.profile,
    bind: { lan: "127.0.0.1", port: 0 },
    exec: async () => ({ code: 1, stdout: "", stderr: "" }),
  },
});
try {
  await cli("start");
  assert.match(await cli("status"), /Runs without a window/);
  const { url } = await control(profile, "window");
  const attached = await openApp();
  assert.equal(new URL(attached.page.url()).origin, new URL(url).origin);
  assert.equal(await kind(), "serve", "The host that ran before still has the profile");
  // The window frame is the system's, so the page draws no buttons of its own.
  assert.equal(await attached.page.locator("[data-window-action=close]").count(), 0);
  await attached.page.screenshot({ path: join(shots, "attached.png"), animations: "disabled" });
  assert.deepEqual(attached.errors, []);
  await attached.stop();
  assert.equal(await kind(), "serve", "Closing the window leaves the host running");
  await cli("stop");
  assert.equal(await kind(), undefined);

  const alone = await openApp();
  assert.match(await cli("status"), /Runs in its window/);

  // Another machine opens in a native window of its own. It is a host of this process here.
  await control(there.profile, "access", { type: "network", mode: "lan" });
  const { code } = await control(there.profile, "access", { type: "code" });
  const { page } = alone;
  const button = (name: string | RegExp) => page.getByRole("button", { name });
  await page.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  await button("Add a machine").click();
  await page.getByLabel("Pairing link").fill(code!.links[0].url);
  await button(/^Pair$/).click();
  const opened = page.context().waitForEvent("page");
  await button(/^Open /).click();
  const machine = await opened;
  await machine.getByText("Improve project search").first().waitFor();
  assert.equal(new URL(machine.url()).origin, new URL(code!.links[0].url).origin);
  // Its page gets nothing of this app, and cannot leave its host's address.
  await machine.evaluate((url) => void (location.href = url), page.url());
  await machine.waitForTimeout(500);
  assert.equal(new URL(machine.url()).origin, new URL(code!.links[0].url).origin);
  await machine.screenshot({ path: join(shots, "machine.png"), animations: "disabled" });
  assert.deepEqual(alone.errors, []);

  const waiting = run("serve");
  const reader = waiting.stdout.getReader();
  assert.match(new TextDecoder().decode((await reader.read()).value), /already open/);
  await alone.stop();
  await until("takeover", async () => (await kind()) === "serve");
  await cli("stop");
  assert.equal(await waiting.exited, 0);
  console.log("The app opens on a running host, and a waiting host takes over. " + shots);
} finally {
  for (const app of open) await app.stop();
  await control(profile, "stop").catch(() => {});
  await other.close();
  await Bun.sleep(500);
  for (const folder of [profile, there.profile])
    await rm(folder, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() =>
      console.warn("Temporary profile still locked", folder),
    );
}
