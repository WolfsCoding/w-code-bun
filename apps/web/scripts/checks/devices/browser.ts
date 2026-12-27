import { chromium, type Browser, type Page } from "playwright";
import { createServer } from "node:net";
import { copyFile, mkdir, readdir, rm } from "node:fs/promises";
import { extname, join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { firefoxFixture } from "@w-code/testing/firefox";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { browserTools } from "@w-code/browser/tools";
import type { RunAccess } from "@w-code/agents/access";
import { repoPath } from "@w-code/testing/repo";

// Drives the built-in browser in the running workbench, or with --native in the desktop window.
const native = process.argv.includes("--native");
// Draws at twice the size, as on a scaled display.
const sharp = process.argv.includes("--sharp");
const shots = resolve(
  process.env.WCB_SHOTS || "artifacts/browser",
  native ? "native" : sharp ? "sharp" : "web",
);
await mkdir(shots, { recursive: true });
const { profile, root, database } = await fixture();
// Sign-ins only ever come from this made-up profile, never from a browser on this computer.
process.env.WCB_FIREFOX_PROFILES = join(profile, "firefox");
await firefoxFixture(process.env.WCB_FIREFOX_PROFILES);

const style = `<style>
  :root{color-scheme:light dark;font:16px/1.5 system-ui} body{margin:0;background:#f4f6fb;color:#1b2340}
  header{padding:18px 28px;background:#4b5bdc;color:#fff;font-weight:600} main{padding:28px;display:grid;gap:14px;justify-items:start}
  button,input,select{font:inherit;padding:8px 14px;border:1px solid #aab;border-radius:8px}
  @media(prefers-color-scheme:dark){body{background:#11131c;color:#dfe4ff}}
</style>`;
const pages: Record<string, string> = {
  "/": `<title>Orbit dev</title>${style}<header>Orbit</header><main><h1>Projects</h1>
    <input id="q" aria-label="Search projects" placeholder="Search projects" oninput="out.textContent='Looking for '+value">
    <select aria-label="Sort" onchange="out.textContent='Sorted by '+value"><option>Name<option>Date</select>
    <button id="ask" onclick="out.textContent=confirm('Remove Atlas?')?'Removed':'Kept'">Remove Atlas</button>
    <p id="out">Nothing yet</p><a id="next" href="/atlas">Open Atlas</a></main>
    <script>console.log('Loaded', {projects: 3}); console.warn('Tags took 2 s'); console.error('Could not load tags')</script>`,
  "/atlas": `<title>Atlas</title>${style}<header>Orbit</header><main><h1>Atlas</h1><p>Maps for everyone.</p></main>`,
  "/day": `<title>Day</title>${style}<style>@media all{body{background:#fff}}</style><header>Orbit</header>`,
  "/player": `<video src="/video" muted></video>`,
};
let video = "";
const site = Bun.serve({
  port: 0,
  fetch(req) {
    const { pathname } = new URL(req.url);
    const headers = { "content-type": "text/html" };
    if (pathname === "/cookies")
      return new Response(`<title>${req.headers.get("cookie")}</title>`, { headers });
    if (pathname === "/video") return new Response(Bun.file(video));
    return new Response(pages[pathname] ?? "", { headers });
  },
});
{
  const db = new Database(database);
  db.run("CREATE TABLE preferences(scope TEXT PRIMARY KEY, data TEXT NOT NULL)");
  db.run("INSERT INTO preferences VALUES ('device',?)", [JSON.stringify({ browserLinkTarget: "app" })]);
  const row = db.query("SELECT root, data FROM projects").get() as { root: string; data: string };
  const state = JSON.parse(row.data);
  state.threads[0].messages.push({
    role: "assistant",
    text: `The dev server runs at [the project list](${site.url.href}).`,
  });
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
  db.close();
}

let host: ReturnType<typeof startHost> | undefined;
let app: ReturnType<typeof Bun.spawn> | undefined;
let browser: Browser | undefined;
/** Ends the launcher this script started and everything it started. */
function endApp() {
  if (app?.exitCode === null) Bun.spawnSync(["taskkill.exe", "/PID", String(app.pid), "/T", "/F"]);
}
const watchdog = setTimeout(() => {
  console.error("The browser check took too long");
  endApp();
  process.exit(1);
}, 55_000);
async function openWorkbench() {
  if (!native) {
    host = startHost({ root, database, assets: repoPath("dist"), browser: join(profile, "browser") });
    browser = await chromium.launch();
    const context = await browser.newContext({
      viewport: { width: 1550, height: 900 },
      deviceScaleFactor: sharp ? 2 : 1,
    });
    await context.grantPermissions(["clipboard-read", "clipboard-write"]);
    const page = await context.newPage();
    await page.goto(host.url);
    return page;
  }
  const socket = createServer();
  await new Promise<void>((done) => socket.listen(0, "127.0.0.1", done));
  const { port } = socket.address() as { port: number };
  socket.close();
  const bin = repoPath("apps/desktop/build/verify/dev-win-x64/WCodeBun-dev/bin");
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
    if (await fetch(endpoint + "/json/version").then(Boolean, () => false)) break;
    if (app.exitCode !== null) throw Error("Electrobun exited with " + app.exitCode);
    await Bun.sleep(125);
  }
  browser = await chromium.connectOverCDP(endpoint, { timeout: 6000 });
  const context = browser.contexts()[0];
  return context.pages()[0] ?? (await context.waitForEvent("page", { timeout: 6000 }));
}

try {
  const page = await openWorkbench();
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("console", (message) => message.type() === "error" && errors.push(message.text()));
  const checks = async () => {
    await tabsCheck(page);
    await viewCheck(page);
    await recordCheck(page);
    await signInCheck(page);
    if (host) await agentCheck(page);
  };
  await checks().catch(async (error) => {
    await page.screenshot({ path: join(shots, "failed-here.png") });
    throw error;
  });
  assert.deepEqual(errors, []);
  console.log("Browser check passed. Screenshots: " + shots);
} finally {
  clearTimeout(watchdog);
  await browser?.close().catch(() => {});
  endApp();
  await app?.exited;
  await host?.close();
  await site.stop(true);
  await rm(profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 }).catch(() => {});
}

async function tabsCheck(page: Page) {
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  const canvas = pane.locator("canvas");
  const tab = (name: string) => pane.getByRole("tab", { name, exact: true });
  const shot = async (name: string) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  /** The color the page shows at a place, read from the drawn picture. */
  const colorAt = (x: number, y: number) =>
    canvas.evaluate(
      (node: HTMLCanvasElement, [x, y]) => {
        const scale = node.width / node.clientWidth;
        return [
          ...node
            .getContext("2d")!
            .getImageData(x * scale, y * scale, 1, 1)
            .data.slice(0, 3),
        ];
      },
      [x, y],
    );
  const shows = async (x: number, y: number, wanted: number[]) => {
    for (let i = 0; i < 100; i++) {
      const got = await colorAt(x, y).catch(() => [0, 0, 0]);
      if (got.every((value, at) => Math.abs(value - wanted[at]) < 12)) return;
      await page.waitForTimeout(50);
    }
    throw Error(`Expected ${wanted} at ${x}, ${y}, got ${await colorAt(x, y)}`);
  };
  const header = [75, 91, 220];

  await page
    .getByRole("textbox", { name: /Code editor/ })
    .first()
    .waitFor();
  await page.keyboard.press("Control+Shift+j");
  await pane.waitFor();
  await pane.getByRole("button", { name: "Orbit dev localhost:" + site.port }).waitFor();
  await shot("start");
  await pane.getByRole("button", { name: "Orbit dev localhost:" + site.port }).click();
  await tab("Orbit dev").waitFor();
  await shows(400, 20, header);
  await shot("page");

  // Pointer and keys, with characters a German keyboard makes through AltGr and dead keys.
  await canvas.click({ position: { x: 120, y: 214 } });
  await page.keyboard.type("Maß @ 5€");
  await page.evaluate(() => navigator.clipboard.writeText(" café")).catch(() => {});
  if (!native) await page.keyboard.press("Control+v");
  await shot("typed");
  await canvas.click({ position: { x: 70, y: 270 } });
  await page.getByRole("menuitemradio", { name: "Date" }).waitFor();
  await shot("select");
  await page.getByRole("menuitemradio", { name: "Date" }).click();
  await canvas.click({ position: { x: 80, y: 325 } });
  await pane.getByText("Remove Atlas?").waitFor();
  await shot("dialog");
  await pane.getByRole("button", { name: "Cancel" }).click();

  // An element goes to the message being written.
  await pane.getByRole("button", { name: "Mark up the page" }).click();
  const layer = pane.getByRole("application", { name: "Page to mark up" });
  await layer.hover({ position: { x: 90, y: 324 } });
  await shot("picking");
  await layer.click({ position: { x: 90, y: 325 } });
  await pane.getByRole("button", { name: "Attach" }).click();
  await page.locator(".chat-file", { hasText: "button · Remove Atlas" }).waitFor();
  await shot("picked");
  await shows(400, 20, header);

  // Menus and dialogs of the app lie over the page.
  await page.keyboard.press("Control+Shift+p");
  await page
    .getByPlaceholder(/command/i)
    .first()
    .waitFor();
  await shot("palette-over-page");
  await page.keyboard.press("Escape");
  await page.locator("dialog").waitFor({ state: "detached" });

  // The page follows the panel.
  const before = (await canvas.boundingBox())!;
  const divider = page.locator("main > .divider:has(+ .right)");
  const at = (await divider.boundingBox())!;
  // It can be grabbed right beside the line too, over the page.
  await page.mouse.move(at.x + at.width + 1, at.y + 200);
  await page.mouse.down();
  await page.mouse.move(at.x - 180, at.y + 200, { steps: 6 });
  await page.mouse.up();
  await page.waitForFunction(
    (width) => document.querySelector(".wb-page canvas")!.clientWidth < width - 150,
    before.width,
  );
  await shows(300, 20, header);
  await shot("resized");

  // The keyboard of a browser, and history.
  await pane.getByRole("textbox", { name: "Address" }).click();
  await page.keyboard.type(site.url.host + "/atlas");
  await page.keyboard.press("Enter");
  await tab("Atlas").waitFor();
  await pane.getByRole("button", { name: "Back" }).click();
  await tab("Orbit dev").waitFor();
  await pane.getByRole("button", { name: "Forward" }).click();
  await tab("Atlas").waitFor();
  await pane.getByRole("textbox", { name: "Address" }).click();
  await page.keyboard.type("127.0.0.1:9");
  await page.keyboard.press("Enter");
  await pane.getByRole("alert").waitFor();
  await shot("failed");
  await pane.getByRole("button", { name: "Back" }).click();

  // A file takes the middle back and the browser keeps its page.
  await page.keyboard.press("Control+Shift+j");
  await pane.waitFor({ state: "detached" });
  await page.keyboard.press("Control+Shift+j");
  await canvas.waitFor();
  await shows(300, 20, header);

  // Another thread has a browser of its own.
  const threads = page.locator(".threadbar");
  await threads.getByRole("button", { name: "Refine dark mode", exact: true }).click();
  await pane.waitFor({ state: "detached" });
  await threads.getByRole("button", { name: "Improve project search", exact: true }).click();
  await canvas.waitFor();

  // A link of the conversation opens here when asked to.
  const tabs = await pane.getByRole("tab").count();
  const projectLink = page.getByRole("link", { name: "the project list" });
  if (!native) {
    const external = page.context().waitForEvent("page");
    await projectLink.click({ modifiers: ["Control"] });
    const tab = await external;
    await tab.waitForURL(site.url.href);
    await tab.close();
    assert.equal(await pane.getByRole("tab").count(), tabs);
  }
  await projectLink.click();
  await page.waitForFunction(
    (count) => document.querySelectorAll('.wb-browser [role="tab"]').length === count + 1,
    tabs,
  );
  await tab("Orbit dev").waitFor();
  await shows(300, 20, header);
  await shot("link");
  await shows(300, 20, header);
}

/** An agent's tools, called directly as an MCP server would. */
async function agentCheck(page: Page) {
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  const shot = async (name: string) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const thread = await page.evaluate(
    () =>
      document.querySelector<HTMLElement>('[data-thread]:has([aria-current="page"])')?.dataset.thread ??
      "",
  );
  assert.ok(thread);
  const tools = browserTools(host!.browser!);
  const use = async (name: string, args = {}, access: RunAccess = "approval-required") => {
    const result = await tools.find((tool) => tool.name === name)!.call({ thread, access }, args);
    const text = result.content.map((part) => (part.type === "text" ? part.text : "")).join("\n");
    return { text, failed: !!result.isError };
  };
  const refOf = async (name: string) =>
    /\[(p\d+e\d+)\]/.exec(
      (await use("browser_read")).text.split("\n").find((line) => line.includes(`"${name}"`)) ?? "",
    )![1];

  const opening = use("browser_open", { url: site.url.href });
  await pane.getByRole("alertdialog").getByText(site.url.origin, { exact: true }).waitFor();
  await shot("agent-asks");
  await pane.getByRole("button", { name: "Always on this site" }).click();
  assert.ok((await opening).text.includes("Orbit dev"));
  await use("browser_type", { ref: await refOf("Search projects"), text: "maps", clear: true });
  assert.ok((await use("browser_read")).text.includes("Looking for maps"));
  const click = use("browser_click", { ref: await refOf("Remove Atlas") });
  await pane.getByRole("status").getByText('Click "Remove Atlas"').waitFor();
  assert.ok((await click).text.includes("Remove Atlas?"));
  await shot("agent-works");
  await use("browser_dialog", { accept: true });
  const waiting = use("browser_wait", { text: "Never there", seconds: 20 });
  await pane.getByText("Waiting for the page").waitFor();
  await pane.getByRole("button", { name: "Stop", exact: true }).click();
  assert.ok((await waiting).failed);
  assert.ok(
    (await use("browser_read", {}, "full-access")).text.includes("user stopped browser control"),
  );
  await shot("agent-stopped");
  await pane.getByRole("button", { name: "Let it continue" }).click();
  await pane.getByText("You stopped the agent").waitFor({ state: "detached" });
  assert.ok((await use("browser_read")).text.includes("Removed"));
}

/** Records the page while it changes, and plays the file in a browser. */
async function recordCheck(page: Page) {
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  const canvas = pane.locator("canvas");
  const record = pane.getByRole("button", { name: "Record", exact: true });
  // The console was just closed, and a video keeps the size it starts with.
  await page.waitForFunction(() => {
    const node = document.querySelector(".wb-page canvas")!;
    return Math.abs(node.clientHeight - document.querySelector(".wb-space")!.clientHeight) < 2;
  });
  await record.click();
  await page.waitForTimeout(1200);
  await page.screenshot({ path: join(shots, "recording.png") });
  await pane.getByRole("textbox", { name: "Address" }).click();
  await page.keyboard.type(site.url.host + "/day");
  await page.keyboard.press("Enter");
  await pane.getByRole("tab", { name: "Day", exact: true }).waitFor();
  await page.waitForTimeout(1500);
  await record.click();
  const saved = pane.getByRole("status").filter({ hasText: "Recording saved" });
  await saved.waitFor();
  await page.screenshot({ path: join(shots, "recorded.png") });
  const folder = join(profile, "browser-recordings");
  const [name, ...others] = await readdir(folder);
  assert.equal(others.length, 0);
  await copyFile(join(folder, name), join(shots, "video" + extname(name)));
  video = join(folder, name);
  const player = await chromium.launch({ channel: "msedge" });
  const watch = await player.newPage();
  await watch.goto(site.url.origin + "/player");
  const seen = await watch.evaluate(async () => {
    const node = document.querySelector("video")!;
    const pixels: number[] = [];
    const board = document.createElement("canvas").getContext("2d", { willReadFrequently: true })!;
    const { promise, resolve, reject } = Promise.withResolvers<void>();
    node.onended = () => resolve();
    node.onerror = () => reject(Error(node.error?.message));
    node.requestVideoFrameCallback(function look() {
      board.drawImage(node, 5, node.videoHeight - 5, 1, 1, 0, 0, 1, 1);
      pixels.push(board.getImageData(0, 0, 1, 1).data[0]);
      node.requestVideoFrameCallback(look);
    });
    await node.play();
    await promise;
    return { width: node.videoWidth, height: node.videoHeight, seconds: node.currentTime, pixels };
  });
  await player.close();
  assert.ok(seen.seconds > 2.4 && seen.seconds < 8, "It lasts " + seen.seconds);
  assert.ok(seen.pixels[0] < 40 && seen.pixels.at(-1)! > 180, "Colors " + seen.pixels.join());
  console.log(`Recorded ${name}, ${seen.width} × ${seen.height}, ${seen.seconds.toFixed(1)} s`);
  await saved.getByRole("button", { name: "Add to message" }).click();
  await page.locator(".chat-files").getByRole("button", { name, exact: true }).waitFor();
  await saved.waitFor({ state: "detached" });

  // Another tab ends a recording too.
  await record.click();
  await page.waitForTimeout(600);
  await pane.getByRole("tab").first().click();
  await saved.waitFor();
  assert.equal(await record.getAttribute("aria-pressed"), "false");
  await saved.getByRole("button", { name: "Dismiss" }).click();
}

async function signInCheck(page: Page) {
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  await pane.getByRole("button", { name: "New tab" }).click();
  await pane.getByRole("button", { name: "Import sign-ins" }).click();
  const dialog = page.getByRole("dialog", { name: "Import sign-ins" });
  await dialog.getByRole("button", { name: "Firefox · default" }).click();
  await dialog.getByRole("checkbox", { name: "127.0.0.1" }).check();
  await page.waitForTimeout(350);
  await page.screenshot({ path: join(shots, "sign-ins.png") });
  await dialog.getByRole("button", { name: "Import 1 site" }).click();
  await dialog.getByText("1 cookie imported").waitFor();
  await dialog.getByRole("button", { name: "Close" }).click();
  await dialog.waitFor({ state: "detached" });
  await pane.getByRole("textbox", { name: "Address" }).click();
  await page.keyboard.type("127.0.0.1:" + site.port + "/cookies");
  await page.keyboard.press("Enter");
  await pane.getByRole("tab", { name: "session=signed-in", exact: true }).waitFor();
}

async function viewCheck(page: Page) {
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  const canvas = pane.locator("canvas");
  const shot = async (name: string) => {
    await page.waitForTimeout(350);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const pick = async (button: string, item: string) => {
    await pane.getByRole("button", { name: button, exact: true }).click();
    await page.getByRole("menuitemradio", { name: item }).click();
  };
  const drawn = (width: number, height: number) =>
    page.waitForFunction(
      ([width, height]) => {
        const node = document.querySelector<HTMLCanvasElement>(".wb-page canvas")!;
        return node.width === width && node.height === height;
      },
      [width * (sharp ? 2 : 1), height * (sharp ? 2 : 1)],
    );
  const background = (wanted: number) =>
    page.waitForFunction((wanted) => {
      const node = document.querySelector<HTMLCanvasElement>(".wb-page canvas")!;
      const [red] = node.getContext("2d")!.getImageData(5, node.height - 5, 1, 1).data;
      return Math.abs(red - wanted) < 6;
    }, wanted);
  await pick("Page size", "Phone · 390 × 844");
  await drawn(390, 844);
  await pick("Page appearance", "Light");
  await background(244);
  await shot("phone-light");
  await pane.getByRole("button", { name: "Rotate" }).click();
  await drawn(844, 390);
  await pane.getByRole("textbox", { name: "Page width" }).fill("1000");
  await page.keyboard.press("Enter");
  await drawn(1000, 390);
  // The pointer still lands where it points on a page that is drawn smaller.
  const box = (await canvas.boundingBox())!;
  await canvas.click({ position: { x: (90 * box.width) / 1000, y: (270 * box.width) / 1000 } });
  await page.getByRole("menuitemradio", { name: "Date" }).waitFor();
  await page.keyboard.press("Escape");
  await pick("Page appearance", "Dark");
  await background(17);
  await pane.getByRole("button", { name: "Fit the panel" }).click();
  await pane.getByRole("button", { name: "Console", exact: true }).click();
  const log = pane.getByRole("log");
  await log.getByText("Could not load tags").waitFor();
  assert.equal(await log.locator('[data-level="warning"]').count(), 1);
  await shot("console");
  await pane.getByRole("button", { name: "Clear console" }).click();
  await log.getByText("Nothing logged yet").waitFor();
  await pane.getByRole("button", { name: "Close console" }).click();
}
