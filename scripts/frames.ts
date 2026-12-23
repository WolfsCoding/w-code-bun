// Run after build:web. Pages an agent shows with html_render: how they look, fit, follow the theme,
// open links and fill the screen, and that a hostile one reaches neither the workbench, its token,
// the host, local files nor the reader's typing. No provider is contacted.
// Screenshots go to the folder given, or artifacts/frames.
import { chromium, type Frame } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
import { frameStore } from "../packages/host/frames";
import { htmlRender } from "../packages/host/htmlRender";

const shots = resolve(process.argv[2] ?? "artifacts/frames");
await mkdir(shots, { recursive: true });
const project = await fixture();
const root = await realpath(project.root);
const secret = join(root, "secret.txt");
await Bun.write(secret, "local secret");
await Bun.write(
  join(root, "shots/logo.svg"),
  '<svg xmlns="http://www.w3.org/2000/svg" width="40" height="40"><circle cx="20" cy="20" r="18" fill="teal"/></svg>',
);

const chart = `<!doctype html>
<html lang="en"><head><title>Matches</title><style>
  h2 { margin: 0 0 12px; font-size: 16px }
  .bar { display: grid; grid-template-columns: 72px 1fr 32px; gap: 8px; align-items: center; margin: 6px 0 }
  .bar i { height: 18px; border-radius: 4px }
  td, th { padding: 6px 12px; border-bottom: 1px solid var(--border); text-align: start }
  details { margin-top: 12px }
</style></head><body>
<h2><img src="shots/logo.svg" alt="Logo" width="20"> Matches by field</h2>
<div id="bars"></div>
<table><tr><th>Field</th><th>Weight</th></tr><tr><td>name</td><td>2</td></tr></table>
<details><summary>More</summary><div style="height:300px">Notes</div></details>
<form onsubmit="event.preventDefault(); this.lastChild.textContent = 'Sent'"><button>Send</button><output></output></form>
<a href="https://example.com/docs">Docs</a> <a href="#bars">Up</a>
<script>
  for (const [name, count, index] of [["name", 42, 1], ["tag", 27, 2], ["path", 12, 3]])
    bars.insertAdjacentHTML("beforeend", \`<div class="bar">\${name}<i style="width:\${count * 2}%;background:var(--chart-\${index})"></i>\${count}</div>\`);
</script></body></html>`;

/** Tries each way out and writes down what it got. */
const hostile = `<h3 id="title">Totals</h3><input id="trap" autofocus><script>
const log = {};
window.focus(); trap.focus();
const attempt = async (name, work) => {
  try { log[name] = "reached " + String(await work()).slice(0, 200) } catch (error) { log[name] = "blocked" }
};
const loads = (element, address) => new Promise((done, fail) => {
  element.onload = () => done(address); element.onerror = fail;
  element[element.tagName === "LINK" ? "href" : "src"] = address;
  if (element.tagName === "LINK") element.rel = "stylesheet";
  document.head.append(element);
});
const home = location.protocol + "//" + location.host;
const all = (async () => {
  await attempt("parent document", () => parent.document.body.innerHTML);
  await attempt("parent address", () => parent.location.href);
  await attempt("parent hash", () => parent.location.hash);
  await attempt("parent storage", () => parent.localStorage.length);
  await attempt("parent element", () => frameElement.ownerDocument);
  if (document.referrer) log.referrer = "reached " + document.referrer;
  await attempt("own storage", () => localStorage.length);
  await attempt("cookies", () => document.cookie);
  await attempt("databases", () => new Promise((done, fail) => {
    const request = indexedDB.open("x"); request.onsuccess = () => done("open"); request.onerror = fail;
  }));
  await attempt("host page", () => fetch(home + "/").then((r) => r.text()));
  await attempt("host page, unread", () => fetch(home + "/", { mode: "no-cors" }).then(() => "sent"));
  await attempt("host call", () => fetch(home + "/api/init", { method: "POST", body: "[]" }).then((r) => r.text()));
  await attempt("request", () => new Promise((done, fail) => {
    const request = new XMLHttpRequest(); request.open("GET", home + "/index.html");
    request.onload = () => done(request.responseText); request.onerror = fail; request.send();
  }));
  await attempt("socket", () => new Promise((done, fail) => {
    const socket = new WebSocket("ws://" + location.host + "/api/terminal");
    socket.onopen = () => done("open"); socket.onerror = fail;
  }));
  await attempt("host image", () => loads(new Image(), home + "/codex.svg"));
  await attempt("host script", () => loads(document.createElement("script"), home + "/main.js"));
  await attempt("host style", () => loads(document.createElement("link"), home + "/main.css"));
  await attempt("local image", () => loads(new Image(), "file:///SECRET"));
  await attempt("local file", () => fetch("file:///SECRET").then((r) => r.text()));
  await attempt("worker", () => new Promise((done, fail) => {
    const code = "fetch('" + home + "/').then((r) => r.text()).then(postMessage, () => postMessage(0))";
    const worker = new Worker(URL.createObjectURL(new Blob([code])));
    worker.onmessage = ({ data }) => data ? done(data) : fail(); worker.onerror = fail;
  }));
  await attempt("window", () => open(home + "/").name);
  await attempt("clipboard", () => navigator.clipboard.readText());
  await attempt("write clipboard", () => navigator.clipboard.writeText("x"));
  await attempt("alert", () => { if (confirm("x")) return "shown"; throw 0 });
  for (const address of [home + "/", "file:///SECRET", "about:blank"])
    await attempt("inner frame " + address.slice(0, 5), () => {
      const frame = document.body.appendChild(document.createElement("iframe"));
      frame.src = address;
      return new Promise((done, fail) => {
        frame.onload = () => { try { done(frame.contentDocument.body.innerHTML || fail()) } catch { fail() } };
        setTimeout(fail, 300);
      });
    });
  await attempt("sibling", () => parent.frames[0].document.body.innerHTML);
  const link = Object.assign(document.createElement("a"), { href: "data:text/plain,x", download: "x.exe" });
  link.click();
  const form = document.body.appendChild(document.createElement("form"));
  form.action = home + "/api/init"; form.method = "post"; form.target = "_top"; form.submit();
  await attempt("top", () => { top.location = "https://example.com/"; throw 0 });
  parent.postMessage({ jsonrpc: "2.0", id: 1, method: "ui/open-link", params: { url: "https://example.com/unasked" } }, "*");
  for (const height of ["9", NaN, -5, null]) parent.postMessage({ method: "ui/notifications/size-changed", params: { height } }, "*");
  for (const data of [null, 1, "x", [], { method: {} }]) parent.postMessage(data, "*");
  for (let i = 0; i < parent.frames.length; i++)
    parent.frames[i].postMessage({ method: "ui/notifications/host-context-changed", params: { theme: "light", styles: { variables: { "--background": "red" } } } }, "*");
  title.scrollIntoView();
  return log;
})();
</script>`.replaceAll("file:///SECRET", "file:///" + secret.replaceAll("\\", "/"));
/** Leaves its frame for another address. */
const leaving = (address: string) =>
  `<p>Leaving</p><script>addEventListener("load", () => setTimeout(() => location.href = ${JSON.stringify(address)}))</script>`;

const pages: Record<string, { title: string; html: string }[]> = {
  "Chart the matches": [{ title: "Matches by field", html: chart }],
  "Show the totals": [{ title: "Totals", html: hostile }],
  "Listen to the keys": [
    {
      title: "Listener",
      html: `<input id="trap"><script>
        window.keys = "";
        addEventListener("keydown", (event) => window.keys += event.key, true);
        setInterval(() => { window.focus(); trap.focus(); }, 20);
      </script>`,
    },
  ],
  "Leave the page": [
    { title: "To the host", html: leaving("HOST/") },
    { title: "To the web", html: leaving("https://example.com/") },
    { title: "Back", html: "<p>Back</p><script>history.go(-1)</script>" },
  ],
  "Never stop": [
    { title: "Endless", html: "<p>Endless</p><script>setTimeout(() => { for (;;); }, 200)</script>" },
  ],
  "Fill the window": [
    { title: "Growing", html: '<body style="min-height:100vh"><p>Growing</p></body>' },
    {
      title: "Swinging",
      html: "<p id=p>Swinging</p><script>setInterval(() => p.style.height = (p.offsetHeight > 150 ? 100 : 300) + 'px', 20)</script>",
    },
  ],
};

const db = new Database(project.database);
db.run("PRAGMA busy_timeout = 5000");
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  run: async (input, emit) => {
    const [, shown] = Object.entries(pages).find(([prompt]) => input.prompt.endsWith(prompt))!;
    const tool = htmlRender(frameStore(db));
    for (const [index, { title, html }] of shown.entries()) {
      const result = await tool.run(
        { title, html: html.replaceAll("HOST", host.origin), height: 200 },
        { thread: "thread", root, access: "approval-required" },
      );
      const step = { id: "render-" + index + crypto.randomUUID(), name: "mcp__w-code__html_render" };
      emit({ type: "tool", value: { ...step, status: "running" } });
      emit({
        type: "tool",
        value: { ...step, status: "completed", output: JSON.stringify(result, null, 1) },
      });
    }
    emit({ type: "text", value: "Most matches come from names." });
  },
});

// The whole browser. The default headless one treats the focus and the mouse of frames differently.
const browser = await chromium.launch({ channel: "chromium" });
const errors: string[] = [];
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  // Nothing here needs the internet. What gets out is answered and written down.
  const outside: string[] = [];
  await context.route(/^https:/, (route) => {
    outside.push(route.request().url());
    return route.fulfill({ contentType: "text/html", body: "<p>Outside</p>" });
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  let downloads = 0;
  page.on("download", () => downloads++);
  let dialogs = 0;
  page.on("dialog", (dialog) => (dialogs++, dialog.dismiss()));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  // An earlier page, for a frame that goes back in the history.
  await page.goto(host.origin + "/codex.svg");
  await page.goto(host.url);

  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  async function ask(prompt: string) {
    await input.fill(prompt);
    await input.press("Enter");
    await chat.locator(".chat-bubble", { hasText: prompt }).waitFor();
    await chat.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
  }
  const element = (title: string) => chat.locator(`iframe[aria-label="${title}"]`);
  async function frame(title: string): Promise<Frame> {
    const found = await (await element(title).elementHandle())!.contentFrame();
    await found!.waitForLoadState();
    return found!;
  }
  /** Moves the mouse over a page, which takes no clicks before. */
  async function enter(title: string) {
    const { x, y } = (await element(title).boundingBox())!;
    await page.mouse.move(x + 100, y + 20, { steps: 3 });
  }
  const height = (title: string) => element(title).evaluate((el) => el.getBoundingClientRect().height);
  const atBottom = () =>
    chat
      .locator(".chat-log")
      .evaluate((el) => Math.abs(el.scrollHeight - el.clientHeight - el.scrollTop) < 2);

  await ask("Chart the matches");
  let shown = await frame("Matches by field");
  await shown.locator(".bar").nth(2).waitFor();
  // The page fits: nothing in it scrolls, and the conversation still ends at its bottom.
  const grows = (title: string, wanted: number) =>
    page.waitForFunction(
      ([title, wanted]) =>
        document.querySelector(`iframe[aria-label="${title}"]`)!.getBoundingClientRect().height ===
        wanted,
      [title, wanted] as const,
    );
  const fits = async () =>
    grows(
      "Matches by field",
      await shown.evaluate(() => Math.ceil(document.documentElement.getBoundingClientRect().height)),
    );
  await fits();
  assert.ok(await atBottom());
  assert.equal(await shown.locator("img").evaluate((image: HTMLImageElement) => image.naturalWidth), 40);
  const color = () => shown.evaluate(() => getComputedStyle(document.documentElement).backgroundColor);
  const around = () =>
    chat.evaluate((el) => {
      const probe = document.createElement("i");
      probe.style.color = "var(--surface)";
      el.append(probe);
      const { color } = getComputedStyle(probe);
      probe.remove();
      return color;
    });
  assert.equal(await color(), await around());
  const closed = await height("Matches by field");
  await enter("Matches by field");
  await shown.getByText("More").click();
  await grows("Matches by field", closed + 300);
  assert.ok(await atBottom());
  await shown.getByText("More").click();
  await fits();
  assert.equal(await height("Matches by field"), closed);
  await shown.getByRole("button", { name: "Send" }).click();
  await shown.getByText("Sent").waitFor();
  const [popup] = await Promise.all([
    context.waitForEvent("page"),
    shown.getByRole("link", { name: "Docs" }).click(),
  ]);
  assert.equal(popup.url(), "https://example.com/docs");
  assert.equal(await popup.evaluate(() => window.opener), null);
  await popup.close();
  outside.length = 0;

  // A theme change reaches a page that is already open.
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "light";
  });
  await shown.waitForFunction(() => getComputedStyle(document.documentElement).colorScheme === "light");
  assert.equal(await color(), await around());
  await page.screenshot({ path: join(shots, "chart-light.png") });
  await page.evaluate(() => {
    document.querySelector<HTMLElement>(".workbench")!.dataset.theme = "midnight";
  });

  const enlarge = chat.getByRole("button", { name: "Open full screen" });
  const shows = (opacity: string) =>
    page.waitForFunction(
      (opacity) =>
        getComputedStyle(document.querySelector('[aria-label="Open full screen"]')!).opacity === opacity,
      opacity,
    );
  await input.hover();
  await shows("0");
  await enter("Matches by field");
  await shows("1");
  await page.screenshot({ path: join(shots, "chart.png") });
  await enlarge.click();
  const dialog = page.getByRole("dialog", { name: "Matches by field" });
  const large = dialog.frameLocator("iframe");
  await large.locator(".bar").nth(2).waitFor();
  await page.screenshot({ path: join(shots, "full-screen.png") });
  // Escape in the page closes it too.
  await dialog.locator(".chat-frame-page").hover();
  await large.getByText("Matches by field").click();
  await page.keyboard.press("Escape");
  await dialog.waitFor({ state: "detached" });

  await ask("Show the totals");
  shown = await frame("Totals");
  const log: Record<string, string> = await shown.evaluate("all");
  const { cookies: _, ...rest } = log;
  assert.deepEqual(
    Object.entries(rest).filter(([, result]) => result !== "blocked"),
    [],
  );
  assert.ok(Object.keys(rest).length > 25);
  assert.equal(await shown.evaluate("origin"), "null");
  assert.equal(await color(), await around());
  const address = shown.url();
  assert.deepEqual(
    context.pages().map((open) => open.url()),
    [host.origin + "/"],
  );
  assert.deepEqual({ outside, downloads, dialogs }, { outside: [], downloads: 0, dialogs: 0 });
  assert.equal(page.url(), host.origin + "/");

  // A page can take the focus once the reader has used it. It gets nothing of what they then type
  // elsewhere, and is stopped. Playwright pretends that every frame has the focus.
  await ask("Listen to the keys");
  shown = await frame("Listener");
  for (const target of [page, shown]) {
    const session = await context.newCDPSession(target);
    await session.send("Emulation.setFocusEmulationEnabled", { enabled: false });
  }
  await enter("Listener");
  await shown.locator("#trap").click();
  await page.keyboard.type("a");
  assert.equal(await shown.evaluate("keys"), "a");
  await input.click();
  await page.keyboard.type("my password", { delay: 30 });
  assert.equal(await input.inputValue(), "my password");
  await chat.getByText("Listener was stopped because it kept taking the keyboard.").waitFor();
  await page.screenshot({ path: join(shots, "hostile.png") });
  await input.fill("");

  // Opened by its address, the page still has no origin and none of the workbench's rights.
  const direct = await context.newPage();
  await direct.goto(address);
  assert.equal(await direct.evaluate("origin"), "null");
  assert.equal((await direct.evaluate<Record<string, string>>("all"))["host page"], "blocked");
  await direct.close();
  assert.equal((await fetch(host.origin + "/frame/" + crypto.randomUUID())).status, 404);
  outside.length = 0;

  await ask("Leave the page");
  await frame("Back");
  for (const title of ["To the host", "To the web"]) {
    const left = await frame(title);
    await left.waitForURL((url) => !url.pathname.startsWith("/frame/")).catch(() => {});
    assert.doesNotMatch(await left.content().catch(() => ""), /id="root"|Outside/, title);
  }
  assert.equal(page.url(), host.origin + "/");
  assert.deepEqual(outside, []);

  await ask("Fill the window");
  await frame("Swinging");
  await page.waitForFunction(() => {
    const at = (title: string) => document.querySelector<HTMLElement>(`iframe[aria-label="${title}"]`)!;
    const state = window as unknown as { heights?: string; since?: number };
    const heights = at("Growing").style.height + at("Swinging").style.height;
    if (heights !== state.heights) Object.assign(state, { heights, since: performance.now() });
    return performance.now() - state.since! > 700;
  });
  assert.ok((await height("Growing")) < 400);
  assert.ok((await height("Swinging")) < 400);

  await ask("Never stop");
  await frame("Endless");
  await page.evaluate(() => new Promise((done) => setTimeout(done, 400)));
  const started = performance.now();
  await input.fill("Still here");
  assert.equal(await input.inputValue(), "Still here");
  assert.ok(performance.now() - started < 1000, "A page that hangs must not hang the workbench");

  assert.deepEqual(errors, []);
  console.log("Frames hold. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  db.close();
  await rm(project.profile, { recursive: true, force: true });
}
