// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. The desktop app reads a policy before it opens
// a window: a valid one is shown in Settings, and one it cannot use stops the start.
// WCB_POLICY_SHOTS=<folder> also saves a screenshot.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const { profile, root } = await fixture();
const bin = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev/bin");
const file = join(profile, "policy.json");
const start = (port?: number) =>
  Bun.spawn([join(bin, "launcher.exe")], {
    cwd: bin,
    env: {
      ...process.env,
      WCB_VERIFY: "1",
      WCB_FOLDER: root,
      WCB_PROFILE: profile,
      WCB_DEV_POLICY: file,
      WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
      WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: port ? `--remote-debugging-port=${port}` : "",
    },
    stdout: "pipe",
    stderr: "pipe",
  });
const stop = (app: ReturnType<typeof start>) =>
  app.exitCode === null && Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
const policy = {
  schemaVersion: 1,
  organization: "Orbit Labs",
  // Without this the page follows the language of the computer.
  settings: { language: { value: "en", locked: true } },
  limits: { updates: false },
};
let app: ReturnType<typeof start> | undefined;
try {
  await Bun.write(file, JSON.stringify({ ...policy, limits: { clients: [] } }));
  app = start();
  const output = Promise.all([new Response(app.stdout).text(), new Response(app.stderr).text()]);
  const ended = await Promise.race([app.exited.then(() => true), Bun.sleep(20_000)]);
  assert.ok(ended, "The app started with a policy it cannot use");
  assert.match((await output).join(""), /does not know "clients" in "limits"/);

  await Bun.write(file, JSON.stringify(policy));
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const { port } = socket.address() as { port: number };
  socket.close();
  app = start(port);
  const endpoint = "http://127.0.0.1:" + port;
  const answers = () =>
    fetch(endpoint + "/json/version").then(
      (response) => response.ok,
      () => false,
    );
  for (let i = 0; i < 80 && !(await answers()); i++) {
    if (app.exitCode !== null) throw Error("The app ended with " + app.exitCode);
    await Bun.sleep(125);
  }
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  const [context] = browser.contexts();
  const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 }));
  page.setDefaultTimeout(7500);
  await page.setViewportSize({ width: 1450, height: 900 });
  await page.locator(".composer").first().waitFor();
  await tip(page, "Settings").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "About", exact: true }).click();
  await settings.getByText("This computer is managed by Orbit Labs.").waitFor();
  await settings.locator("#pref-update").getByText("Managed by Orbit Labs").waitFor();
  const shots = process.env.WCB_POLICY_SHOTS;
  if (shots) {
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, "native.png"), animations: "disabled" });
  }
  await browser.close();
  console.log("The desktop app showed a valid policy and did not start with an invalid one.");
} finally {
  if (app) stop(app);
  await Bun.sleep(1200);
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 }).catch(() =>
    console.warn("Temporary profile still locked", profile),
  );
}
