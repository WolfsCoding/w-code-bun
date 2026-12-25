// Windows, after `WCB_VERIFY_BUILD=1 bun run build`. The desktop app finds an editor on PATH and
// starts it with the open file and the line of the cursor. The editor is a script that notes its
// arguments. A first argument is a folder for a screenshot.
import { strict as assert } from "node:assert";
import { mkdir, rm, watch } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromium } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
const { profile, root } = await fixture();
const bin = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev/bin");
const tools = join(profile, "tools");
await mkdir(tools);
await Bun.write(
  join(tools, "zed.cmd"),
  `@>"%~dp0seen.tmp" echo %*\r\n@ren "%~dp0seen.tmp" seen.txt\r\n`,
);
const socket = createServer();
await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
const { port } = socket.address() as { port: number };
socket.close();
const app = Bun.spawn([join(bin, "launcher.exe")], {
  cwd: bin,
  env: {
    ...process.env,
    PATH: tools + ";" + process.env.PATH,
    WCB_VERIFY: "1",
    WCB_FOLDER: root,
    WCB_PROFILE: profile,
    WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: "--lang=en-US --remote-debugging-port=" + port,
  },
  stdout: "ignore",
  stderr: "ignore",
});
try {
  const endpoint = "http://127.0.0.1:" + port;
  const answers = () =>
    fetch(endpoint + "/json/version").then(
      (response) => response.ok,
      () => false,
    );
  for (let i = 0; i < 120 && !(await answers()); i++) {
    if (app.exitCode !== null) throw Error("The app ended with " + app.exitCode);
    await Bun.sleep(125);
  }
  const browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  const [context] = browser.contexts();
  const page = context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 }));
  page.setDefaultTimeout(7500);
  await page.getByRole("textbox", { name: "Code editor, src/search.ts" }).click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.press("ArrowDown");
  await tip(page, "Open file in…").click();
  const zed = page.getByRole("menuitem", { name: "Zed" });
  await zed.waitFor();
  if (shots) {
    await mkdir(shots, { recursive: true });
    await page.screenshot({ path: join(shots, "native.png"), animations: "disabled" });
  }
  const changes = watch(tools, { signal: AbortSignal.timeout(7500) });
  await zed.click();
  for await (const { filename } of changes) if (filename === "seen.txt") break;
  const seen = (await Bun.file(join(tools, "seen.txt")).text()).trim();
  assert.equal(seen.replaceAll('"', ""), join(root, "src", "search.ts") + ":2:1");
  await browser.close();
  console.log("The desktop app opened the file at its line in an editor it found.");
} finally {
  if (app.exitCode === null) Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
  await Bun.sleep(1200);
  await rm(profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 300 }).catch(() =>
    console.warn("Temporary profile still locked", profile),
  );
}
