// Run after build:web. The dev server of another machine: shared there, forwarded to a port of this
// computer, and opened in that machine's window in the built-in browser. Both hosts run in this
// process on loopback, and the other one takes 127.0.0.2 for its own, so its ports are not already
// this computer's. Screenshots go to the folder given, or artifacts/dev-servers.
import { chromium, type Page } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { noClis } from "@w-code/testing/noClis";
import { inLight } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/dev-servers");
await mkdir(shots, { recursive: true });
const secrets = new Map<string, SecretStore>();
let answer = "";
async function machine(loopback?: string[]) {
  const project = await fixture();
  await noClis(project.profile);
  const host = startHost({
    database: project.database,
    assets: repoPath("dist"),
    connect: {},
    browser: join(project.profile, "browser"),
    run: async (_, emit) => emit({ type: "text", value: answer }),
    remote: {
      profile: project.profile,
      loopback,
      bind: { lan: "127.0.0.1", port: 0 },
      machineSecrets(id) {
        if (!secrets.has(id)) secrets.set(id, memorySecrets());
        return secrets.get(id)!;
      },
      exec: async () => ({ code: 1, stdout: "", stderr: "" }),
    },
  });
  return { ...project, host };
}
const here = await machine();
const there = await machine(["127.0.0.2"]);
let visits = 0;
const page = () => {
  visits++;
  return new Response(
    `<!doctype html><title>Corner shop</title><style>body{font:20px system-ui;margin:0;background:#fdf6ec;color:#3b2a1a}
    header{background:#c2571a;color:#fff;padding:20px 32px}main{padding:32px}</style>
    <header>Corner shop</header><main><h1>Fresh bread at seven</h1><a href="/">Order</a></main>`,
    { headers: { "content-type": "text/html" } },
  );
};
// The other machine's own browser opens it at 127.0.0.1, and a forwarded port leads to 127.0.0.2.
const shop = Bun.serve({ hostname: "127.0.0.1", port: 0, fetch: page });
const port = shop.port!;
const shopThere = Bun.serve({ hostname: "127.0.0.2", port, fetch: page });
answer = `The shop runs at http://localhost:${port}/ now.`;
async function access(...args: unknown[]) {
  const response = await fetch(there.host.origin + "/api/access", {
    method: "POST",
    headers: {
      origin: there.host.origin,
      authorization: "Bearer " + new URL(there.host.url).hash.slice(1),
    },
    body: JSON.stringify(args),
  });
  assert.ok(response.ok, await response.clone().text());
  return response.json();
}
await access({ type: "network", mode: "lan" });
const link: string = (await access({ type: "code" })).code.links[0].url;

const browser = await chromium.launch();
const errors: string[] = [];
const button = (page: Page, name: string | RegExp) => page.getByRole("button", { name, exact: true });
async function shot(page: Page, name: string) {
  await page.mouse.move(2, 2);
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
}
const context = await browser.newContext({
  viewport: { width: 1450, height: 950 },
  locale: "en-US",
  reducedMotion: "reduce",
});
context.setDefaultTimeout(10_000);
context.on("page", (page) => page.on("pageerror", (error) => errors.push(error.message)));
const openThread = (page: Page) =>
  page.locator(".threadbar").getByRole("button", { name: "Add keyboard shortcuts" }).click();
async function command(page: Page, name: string) {
  await page.keyboard.press("Control+k");
  const input = page.getByRole("combobox", { name: "Type a command", exact: true });
  await input.fill(name);
  await input.press("Enter");
}
try {
  const near = await context.newPage();
  await near.goto(here.host.url);
  await openThread(near);
  await command(near, "Forward a port from another machine");
  await button(near, "Add a machine").click();
  await near.getByLabel("Pairing link").fill(link);
  await button(near, "Pair").click();
  const servers = button(near, /^Dev servers on /);
  await servers.click();
  await near.getByText(/does not share its dev servers/).waitFor();
  await shot(near, "not-shared");
  await servers.click();

  // The machine's window, before and after its owner shares the dev servers.
  const popup = context.waitForEvent("page");
  await button(near, /^Open /).click();
  const window = await popup;
  await openThread(window);
  assert.equal(await window.getByText("Toggle browser").count(), 0);
  await command(window, "W Connect");
  await window.getByText(/^Not shared/).waitFor();

  const owner = await context.newPage();
  await owner.goto(there.host.url);
  await openThread(owner);
  await command(owner, "W Connect");
  await button(owner, "Sharing & access").first().click();
  const toggle = owner.getByRole("switch", { name: "Dev servers" });
  assert.equal(await toggle.getAttribute("aria-checked"), "false", "Off until the owner says so");
  const loaded = window.waitForEvent("load");
  await toggle.click();
  await owner.getByText(/databases and other programs/).waitFor();
  await shot(owner, "shared");
  await loaded;

  await near.bringToFront();
  await servers.click();
  const forward = button(near, "Forward port " + port);
  await forward.waitFor();
  await near.getByText("Corner shop").waitFor();
  await shot(near, "servers");
  await forward.click();
  await near.getByText(`, port ${port} there`).waitFor();
  const opened = near
    .getByRole("group", { name: /^Dev servers on / })
    .getByRole("link", { name: "Open" });
  const address = (await opened.getAttribute("href"))!;
  assert.notEqual(new URL(address).port, String(port), "The port was taken here");
  const before = visits;
  assert.match(await (await fetch(address)).text(), /Fresh bread/);
  assert.equal(visits, before + 1);
  await shot(near, "forwarded");
  await inLight(near, here.host.url, () => shot(near, "forwarded-light-narrow"));

  // In the machine's window a localhost link means that machine, so its own browser opens it.
  await window.bringToFront();
  const composer = window.getByLabel("Message agent");
  await composer.fill("Start the shop");
  await composer.press("Enter");
  await window
    .getByRole("link", { name: `localhost:${port}` })
    .first()
    .click();
  const pane = window.getByRole("region", { name: "Browser" });
  await pane.getByRole("tab", { name: "Corner shop" }).waitFor();
  // The picture came over: the header's color is on it.
  await window.waitForFunction(() => {
    const canvas = document.querySelector<HTMLCanvasElement>(".wb-browser canvas");
    const pixel = canvas?.width && canvas.getContext("2d")?.getImageData(5, 5, 1, 1).data;
    return !!pixel && pixel[0] > 180 && pixel[2] < 60;
  });
  assert.equal(await pane.getByRole("button", { name: "Open in your browser" }).count(), 0);
  await shot(window, "browser");
  await pane.getByRole("button", { name: "New tab" }).click();
  await pane.getByText("Local servers").waitFor();
  assert.equal(await pane.getByText("Import sign-ins…").count(), 0);
  await window.setViewportSize({ width: 480, height: 860 });
  await shot(window, "browser-narrow");
  await window.setViewportSize({ width: 1450, height: 950 });

  const again = window.waitForEvent("load");
  await owner.bringToFront();
  await toggle.click();
  await again;
  await window.locator(".threadbar").waitFor();
  assert.equal(await window.getByRole("region", { name: "Browser" }).count(), 0);
  await assert.rejects(fetch(address), "The forwarded port leads nowhere any more");
  await near.bringToFront();
  await button(near, "Stop forwarding port " + port).click();
  await button(near, "Stop forwarding port " + port).waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Dev servers of another machine work. Screenshots are in " + shots);
} catch (error) {
  for (const [i, page] of context.pages().entries()) await shot(page, "failed-" + i).catch(() => {});
  throw error;
} finally {
  await browser.close();
  await Promise.all([shop.stop(true), shopThere.stop(true)]);
  for (const { host, profile } of [here, there]) {
    await host.close();
    await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  }
}
