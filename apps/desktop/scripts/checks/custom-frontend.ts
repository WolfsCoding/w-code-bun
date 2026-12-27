import { strict as assert } from "node:assert";
import { dlopen, ptr } from "bun:ffi";
import { existsSync } from "node:fs";
import { cp, realpath, rm } from "node:fs/promises";
import { createServer } from "node:net";
import { join } from "node:path";
import { chromium, type Browser, type Page } from "playwright";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

// Run on Windows after `WCB_VERIFY_BUILD=1 bun run build`. Drives the desktop app with a throwaway
// profile, its picker window and a dev server of this checkout included. Pass a directory to
// record the picker.
const project = await fixture();
const profile = await realpath(project.profile);
const build = join(profile, "fork");
await cp(repoPath("dist"), build, { recursive: true });
const index = join(build, "index.html");
const html = await Bun.file(index).text();
const version = (name: string) => Bun.write(index, html.replace("<body>", `<body data-fork="${name}">`));
await version("one");
const choice = join(profile, "custom-frontend.json");

const { symbols: user } = dlopen("user32.dll", {
  FindWindowExW: { args: ["usize", "usize", "ptr", "ptr"], returns: "usize" },
  GetWindowThreadProcessId: { args: ["usize", "ptr"], returns: "u32" },
  GetMenu: { args: ["usize"], returns: "usize" },
  GetSubMenu: { args: ["usize", "i32"], returns: "usize" },
  GetMenuItemCount: { args: ["usize"], returns: "i32" },
  GetMenuStringW: { args: ["usize", "u32", "ptr", "i32", "u32"], returns: "i32" },
  SendMessageW: { args: ["usize", "u32", "usize", "ptr"], returns: "usize" },
  PostMessageW: { args: ["usize", "u32", "usize", "usize"], returns: "i32" },
});
type Handle = number | bigint;
// Electrobun menus report by position (MNS_NOTIFYBYPOS), so a click arrives as this message.
const WM_MENUCOMMAND = 0x126;
function read(fill: (buffer: ReturnType<typeof ptr>, size: number) => number) {
  const buffer = Buffer.alloc(1024);
  return buffer.toString("utf16le", 0, fill(ptr(buffer), 512) * 2);
}
function* children(parent: Handle): Generator<Handle> {
  for (let at: Handle = 0; (at = user.FindWindowExW(parent, at, null, null));) yield at;
}
async function until<T>(what: string, find: () => T | undefined | false) {
  for (let i = 0; i < 100; i++) {
    const found = find();
    if (found) return found;
    await Bun.sleep(100);
  }
  throw Error("Timed out: " + what);
}

const socket = createServer();
await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
const { port } = socket.address() as { port: number };
socket.close();
const bin = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev/bin");
const app = Bun.spawn([join(bin, "launcher.exe")], {
  cwd: bin,
  env: {
    ...process.env,
    WCB_VERIFY: "1",
    WCB_FOLDER: project.root,
    WCB_PROFILE: profile,
    WEBVIEW2_USER_DATA_FOLDER: join(profile, "webview"),
    WEBVIEW2_ADDITIONAL_BROWSER_ARGUMENTS: `--remote-debugging-port=${port}`,
  },
  stdout: "inherit",
  stderr: "inherit",
});
/** Starts this checkout's dev server and resolves with its address. */
async function startServer() {
  const server = Bun.spawn([process.execPath, "apps/web/scripts/dev.ts"], {
    cwd: repoPath("."),
    env: { ...process.env, WCB_PROFILE: profile },
    stdout: "pipe",
  });
  let printed = "";
  for await (const text of server.stdout.pipeThrough(new TextDecoderStream())) {
    printed += text;
    const url = /hot reload: (\S+)/.exec(printed)?.[1];
    if (url) return { url, stop: () => (server.kill(), server.exited) };
  }
  throw Error("The dev server stopped: " + printed);
}
let server: Awaited<ReturnType<typeof startServer>> | undefined;
let browser: Browser | undefined;
try {
  for (let i = 0; i < 80 && !browser; i++) {
    browser = await chromium.connectOverCDP("http://127.0.0.1:" + port).catch(() => undefined);
    if (!browser) await Bun.sleep(125);
  }
  assert(browser, "WebView2 did not start");
  const context = browser.contexts()[0];
  const errors: string[] = [];
  const next = async (): Promise<Page> => {
    const page = context.pages()[0] ?? (await context.waitForEvent("page"));
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  };
  /** Runs what swaps the window, and returns the page of the window that took over. */
  async function swap(run: () => unknown) {
    const old = context.pages()[0];
    const opened = context.waitForEvent("page", { timeout: 15000 });
    const closed = old.waitForEvent("close", { timeout: 15000 });
    await run();
    const page = await opened;
    await closed;
    page.setDefaultTimeout(8000);
    page.on("pageerror", (error) => errors.push(error.message));
    return page;
  }
  const controls = (page: Page) => page.locator("[data-window-action=close]");
  const threads = (page: Page) => page.getByText("Improve project search").first().waitFor();
  const origin = (page: Page) => new URL(page.url()).origin;
  const owner = Buffer.alloc(4);
  const ownPids = () => {
    const list = Bun.spawnSync([
      "powershell",
      "-NoProfile",
      "-Command",
      `(Get-CimInstance Win32_Process -Filter "ParentProcessId=${app.pid}").ProcessId`,
    ]).stdout.toString();
    return new Set([app.pid, ...list.split(/\s+/).filter(Boolean).map(Number)]);
  };
  const pids = ownPids();
  const windows = () =>
    [...children(0)].filter((window) => {
      user.GetWindowThreadProcessId(window, ptr(owner));
      return pids.has(owner.readUInt32LE());
    });
  function menu() {
    for (const window of windows()) {
      const bar = user.GetMenu(window);
      const view = bar && user.GetSubMenu(bar, 0);
      if (!view) continue;
      return Array.from({ length: user.GetMenuItemCount(view) }, (_, at) => ({
        label: read((p, size) => user.GetMenuStringW(view, at, p, size, 0x400 /* MF_BYPOSITION */)),
        run: () => user.PostMessageW(window, WM_MENUCOMMAND, at, view),
      }));
    }
  }

  const icon = () =>
    windows().some((window) => user.SendMessageW(window, 0x7f /* WM_GETICON */, 1 /* ICON_BIG */, null));

  let page = await next();
  await page.locator("[data-window-action=close]").waitFor();
  await page
    .locator('.wc-titlebar img[src="/code.svg"]')
    .evaluate((img: HTMLImageElement) => img.decode());
  assert.equal(await page.locator('link[rel="icon"]').getAttribute("href"), "/code.svg");
  await threads(page);
  assert.equal(await page.locator("body[data-fork]").count(), 0);
  assert.equal(menu(), undefined, "The bundled workbench draws its own menu");
  const address = origin(page);

  // View → Use Custom Frontend… in the workbench opens the picker.
  const pick = async () => {
    const opened = context.waitForEvent("page");
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox").fill("Use Custom Frontend");
    await page.keyboard.press("Enter");
    const picker = await opened;
    picker.setDefaultTimeout(8000);
    await picker.getByRole("heading", { name: "Custom frontend" }).waitFor();
    return picker;
  };
  const source = (picker: Page) => picker.getByLabel("Development server URL or build folder");
  const trust = (picker: Page) => picker.getByRole("button", { name: "Trust and Use" }).click();
  /** The window is as tall as what it shows. */
  const fits = (picker: Page) =>
    picker.waitForFunction(
      () => Math.abs(document.forms[0].getBoundingClientRect().height - innerHeight) <= 1,
    );
  let picker = await pick();
  await fits(picker);
  assert.equal(await source(picker).inputValue(), "");
  await source(picker).fill(join(profile, "missing"));
  await trust(picker);
  await picker.getByRole("alert").getByText("index.html").waitFor();
  await fits(picker);
  await Promise.all([picker.waitForEvent("close"), picker.keyboard.press("Escape")]);
  assert(!existsSync(choice));
  assert.equal(origin(page), address);

  picker = await pick();
  await source(picker).fill(build);
  page = await swap(() => trust(picker));
  await page.locator('body[data-fork="one"]').waitFor();
  await threads(page);
  assert.equal(origin(page), address, "The host stays up");
  assert.deepEqual(await Bun.file(choice).json(), { directory: build });
  await controls(page).waitFor();
  assert.equal(menu(), undefined, "The frontend draws its own title bar and menu");
  assert(icon(), "The window keeps the app icon");

  await version("two");
  await page.locator('body[data-fork="two"]').waitFor();
  await threads(page);
  // Longer than the wait for missing window controls.
  await Bun.sleep(11_000);
  assert.equal(await page.locator('body[data-fork="two"]').count(), 1);
  assert.equal(menu(), undefined);

  // A blank page has no way back of its own, so the system's title bar and menu step in.
  const blank = () => Bun.write(index, "<!doctype html><title>Blank</title>");
  page = await swap(blank);
  const labels = () => menu()?.map((item) => item.label);
  assert.deepEqual(labels(), ["Use Custom Frontend…", "Restore Bundled Frontend"]);
  assert(icon(), "The system's title bar keeps the app icon");
  page = await swap(() => version("three"));
  await page.locator('body[data-fork="three"]').waitFor();
  await controls(page).waitFor();
  assert.equal(menu(), undefined);
  page = await swap(blank);
  page = await swap(() => menu()!.at(-1)!.run());
  await controls(page).waitFor();
  await threads(page);
  assert.equal(origin(page), address);
  assert.equal(await page.locator("body[data-fork]").count(), 0);
  assert(!existsSync(choice));
  assert.equal(menu(), undefined);

  // A running dev server is offered by its address.
  server = await startServer();
  picker = await pick();
  assert.equal(await source(picker).inputValue(), server.url);
  await picker.getByRole("button", { name: server.url }).click();
  await picker.locator("[aria-pressed=true]").waitFor();
  await fits(picker);
  const shots = process.argv[2];
  if (shots) await picker.screenshot({ path: join(shots, "picker.png") });
  page = await swap(() => trust(picker));
  await threads(page);
  await controls(page).waitFor();
  assert.equal(await page.locator('script[src^="/client/"]').count(), 1);
  assert.equal(origin(page), address);
  assert.equal((await Bun.file(choice).json()).server, server.url);

  // The window keeps its page while the server is away and loads it again afterwards.
  await page.evaluate(() => document.body.setAttribute("data-kept", ""));
  await server.stop();
  await Bun.sleep(500);
  assert.equal(await page.locator("body[data-kept]").count(), 1);
  server = await startServer();
  await page.locator("body:not([data-kept])").waitFor();
  await threads(page);
  assert.deepEqual(errors, []);
  await controls(page).click();
  await until("exit", () => app.exitCode !== null);
  console.log(
    "Custom frontend passed: picker, swap on one host, rebuild reload, restore and dev server.",
  );
} finally {
  await server?.stop();
  await browser?.close().catch(() => {});
  if (app.exitCode === null) Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
  await Bun.sleep(500);
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }).catch(() =>
    console.warn("Temporary profile still locked", profile),
  );
}
