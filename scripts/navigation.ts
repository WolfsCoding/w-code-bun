import assert from "node:assert/strict";
import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium, type Page } from "playwright";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";

export async function seedProjects(profile: string, database: string) {
  const db = new Database(database);
  try {
    for (const name of ["atlas", "field-notes"]) {
      const folder = join(profile, name);
      await mkdir(folder);
      await cp(join(profile, "orbit", "src"), join(folder, "src"), { recursive: true });
      db.run("INSERT INTO projects SELECT ?, data FROM projects LIMIT 1", [await realpath(folder)]);
    }
  } finally {
    db.close();
  }
}

export async function verifyNavigation(page: Page, native = false) {
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(5000);
  const press = (key: string) => page.keyboard.press(key);
  const shot = async (name: string) => {
    const dir = process.env.WCB_NAV_SHOTS;
    if (!dir) return;
    await mkdir(dir, { recursive: true });
    await page.screenshot({
      path: join(dir, (native ? "desktop-" : "web-") + name + ".png"),
      animations: "disabled",
    });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const picker = page.getByRole("dialog", { name: "Select Projects" });
  const menu = page.getByRole("menu");
  await page.locator(".wc-titlebar").waitFor();
  await page.evaluate(() => document.fonts.ready);
  await page.mouse.move(600, 22);
  assert.equal((await page.locator(".wc-titlebar").boundingBox())?.height, 44);
  assert.equal((await page.locator(".wc-thread-tools").boundingBox())?.width, 40);
  if (native) {
    assert.equal(await page.locator(".wc-window-controls button:visible").count(), 3);
    assert.equal((await button("Maximize").boundingBox())?.width, 46);
  } else {
    assert.equal(await page.locator(".wc-window-controls").count(), 0);
    assert.equal((await page.locator(".wc-hamburger svg").boundingBox())?.x, 14);
    assert.equal((await page.locator(".wc-workspace svg").first().boundingBox())?.x, 53);
  }
  await shot("navigation");
  await button("Application Menu").click();
  await page.getByRole("menu", { name: "File" }).waitFor();
  await press("ArrowRight");
  await page.getByRole("menu", { name: "Edit" }).waitFor();
  await press("ArrowLeft");
  await press("End");
  assert.match(await page.locator(":focus").innerText(), /Settings/);
  await press("Home");
  await shot("file");
  await press("Escape");
  await menu.waitFor({ state: "hidden" });
  await press("Alt");
  await page.getByRole("menu", { name: "File" }).waitFor();
  await press("Alt");
  await menu.waitFor({ state: "hidden" });
  await press("Alt+v");
  await page.getByRole("menu", { name: "View" }).waitFor();
  await menu.getByText("Thread Files").click();
  assert.equal(await button("Thread Files").getAttribute("aria-expanded"), "true");
  await button("Thread Files").click();
  assert.equal(await button("Thread Files").getAttribute("aria-expanded"), "false");
  await button("Conversation").click();
  await button("Select Projects").click();
  if (native) await picker.getByText("atlas", { exact: true }).waitFor();
  else assert.equal(await picker.locator(".wc-pick").count(), 1);
  await picker.getByText("orbit", { exact: true }).click();
  assert.equal(await picker.locator(".wc-pick").first().getAttribute("aria-pressed"), "true");
  await page.mouse.move(600, 22);
  await shot("projects");
  await press("Escape");
  await picker.waitFor({ state: "hidden" });
  await press("Control+o");
  await picker.waitFor();
  await button("Show all Projects").click();
  await picker.waitFor({ state: "hidden" });
  assert.match(await button("Select Projects").innerText(), /All Projects/);
  await press("Control+k");
  const input = page.locator('input[aria-label="Type a command"]');
  await input.fill("keyboard shortcuts");
  await press("Escape");
  await press("Control+Shift+p");
  await input.fill("Add keyboard shortcuts");
  await press("Enter");
  await page.locator(".chat-head").getByText("Add keyboard shortcuts").waitFor();
  await press("Control+[");
  await page.locator(".chat-head").getByText("Improve project search").waitFor();
  await press("Control+]");
  await page.locator(".chat-head").getByText("Add keyboard shortcuts").waitFor();
  await press("Control+b");
  assert.equal(await page.locator(".sidebar-host").count(), 0);
  await press("Control+b");
  await press("Control+u");
  await page.getByText(/Codex · 2 replies/).waitFor();
  await press("Escape");
  await button("Select Projects").click();
  await button("New Thread in orbit").click();
  await page.locator(".chat-head").getByText("New thread").waitFor();
  assert.deepEqual(errors, []);
}

if (import.meta.main) {
  const project = await fixture();
  await seedProjects(project.profile, project.database);
  const web = startHost({ ...project, assets: resolve("dist") });
  const opened: [string, boolean][] = [];
  const host = startHost({
    ...project,
    assets: resolve("dist"),
    open: async () => true,
    openRecent: (folder, create) => opened.push([folder, create]),
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1550, height: 824 },
      reducedMotion: "reduce",
    });
    await page.goto(web.url);
    await page.locator(".view-line, .editor-pane textarea").first().waitFor();
    await verifyNavigation(page);
    await page.goto(host.url);
    await page.locator(".wc-titlebar").waitFor();
    for (const create of [false, true]) {
      await page.getByTitle("Select Projects").click();
      if (create) await page.getByTitle("New Thread in atlas").click();
      else await page.locator(".wc-pick").getByText("atlas").click();
      const path = await realpath(join(project.profile, "atlas"));
      await page.waitForLoadState("networkidle");
      assert.deepEqual(opened.at(-1), [path, create]);
    }
    await page.setViewportSize({ width: 360, height: 520 });
    await page.getByTitle("Menu", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Help" }).hover();
    const box = await page.getByRole("menu", { name: "Help" }).boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 360);
    await page.mouse.click(100, 400);
    await page.getByRole("menu").waitFor({ state: "hidden" });
    console.log("Navigation passed in Chromium with three isolated projects");
  } finally {
    await browser.close();
    host.close();
    web.close();
    await rm(project.profile, { recursive: true, force: true });
  }
}
