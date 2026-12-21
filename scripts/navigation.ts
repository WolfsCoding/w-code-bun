import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { cp, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium, type Page } from "playwright";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
import type { RecentProject } from "../packages/protocol";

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
  assert.equal(await picker.locator('.wc-pick[aria-pressed="true"] .clip').innerText(), "orbit");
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
  // The active editor owns indentation. Focus the navigation controls for history.
  await button("Select Projects").focus();
  await press("Control+]");
  await page.locator(".chat-head").getByText("Add keyboard shortcuts").waitFor();
  const sidebar = page.locator(".sidebar-host");
  await press("Control+b");
  await sidebar.waitFor({ state: "hidden" });
  assert.equal(await sidebar.count(), 1, "The hidden sidebar should stay mounted");
  await press("Control+b");
  await sidebar.waitFor({ state: "visible" });
  await press("Control+u");
  await page.getByText(/Codex · 2 replies/).waitFor();
  await press("Escape");
  await button("Select Projects").click();
  await button("New Thread in orbit").click();
  await page.locator(".chat-head").getByText("New thread").waitFor();
  assert.deepEqual(errors, []);
}

// A real sibling checkout, independent of any repository on the developer's machine.
async function seedCheckout(project: Awaited<ReturnType<typeof fixture>>) {
  const git = (...args: string[]) =>
    execFileSync(
      "git",
      [
        "-c",
        "core.autocrlf=false",
        "-c",
        "user.name=Demo",
        "-c",
        "user.email=demo@example.invalid",
        "-c",
        "commit.gpgSign=false",
        "-c",
        "core.hooksPath=/dev/null",
        ...args,
      ],
      {
        cwd: project.root,
        windowsHide: true,
        env: Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key))),
      },
    );
  git("init", "-q");
  git("add", "src");
  git("commit", "-qm", "Orbit fixture");
  const sibling = join(project.profile, "orbit-tools");
  git("worktree", "add", "-q", "--detach", sibling);
  const db = new Database(project.database);
  try {
    db.run("INSERT INTO projects SELECT ?, data FROM projects LIMIT 1", [await realpath(sibling)]);
  } finally {
    db.close();
  }
}

async function verifyPickerPreferences(page: Page) {
  const picker = page.getByRole("dialog", { name: "Select Projects" });
  const labels = () => picker.locator(".wc-pick .clip").allTextContents();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const change = async (order: string, grouping: boolean) => {
    await page.keyboard.press("Control+,");
    await settings.getByLabel("Project order", { exact: true }).selectOption(order);
    const toggle = settings.getByRole("switch", { name: "Project grouping" });
    if ((await toggle.getAttribute("aria-checked")) !== String(grouping)) await toggle.click();
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "hidden" });
    await page.locator(".threadbar .tb-open").first().click({ button: "right" });
    await page.getByRole("menuitem", { name: "Select Projects…" }).click();
    await picker.waitFor();
  };
  await page.getByTitle("Select Projects").click();
  const expand = picker.getByRole("button", { name: "Project worktrees" });
  await expand.waitFor();
  assert.equal((await labels()).length, 3);
  const groupedCount = picker.locator(".wc-pick[aria-pressed] small");
  const total = Number(await groupedCount.innerText());
  await expand.click();
  await picker.getByText("orbit-tools", { exact: true }).waitFor();
  assert.equal(total, Number(await groupedCount.innerText()) + 5);
  await page.mouse.move(600, 22);
  if (process.env.WCB_NAV_SHOTS)
    await page.screenshot({
      path: join(process.env.WCB_NAV_SHOTS, "grouped-worktrees.png"),
      animations: "disabled",
    });
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/openRecent") && response.ok()),
    picker.getByRole("button", { name: "New Thread in orbit-tools" }).click(),
  ]);

  // Exercise optional activity metadata even against a count-only host.
  await page.route("**/api/recentProjects", async (route) => {
    const response = await route.fetch();
    const projects: RecentProject[] = await response.json();
    await route.fulfill({
      response,
      json: projects.map((p) => ({
        ...p,
        createdAt: p.name === "atlas" ? 200 : 100,
        updatedAt: p.name === "atlas" ? 100 : 200,
      })),
    });
  });
  await change("created_at", false);
  await page.waitForFunction(
    () => document.querySelectorAll(".wc-pick .clip")[1]?.textContent === "atlas",
  );
  assert.deepEqual(await labels(), ["orbit", "atlas", "orbit-tools", "field-notes"]);
  await page.keyboard.press("Escape");
  await change("updated_at", false);
  assert.deepEqual(await labels(), ["orbit", "orbit-tools", "field-notes", "atlas"]);
  await page.keyboard.press("Escape");
  await change("manual", true);
  await expand.waitFor();
  const atlas = picker.locator(".wc-pick").filter({ hasText: "atlas" });
  await atlas.press("Alt+ArrowUp");
  assert.deepEqual(await labels(), ["orbit", "atlas", "field-notes"]);
  await atlas.dragTo(picker.locator(".wc-pick").first());
  assert.deepEqual(await labels(), ["atlas", "orbit", "field-notes"]);
  await page.keyboard.press("Escape");
  await page.getByTitle("Select Projects").click();
  assert.deepEqual(await labels(), ["atlas", "orbit", "field-notes"]);
  await page.keyboard.press("Escape");
  await page.unroute("**/api/recentProjects");
}

if (import.meta.main) {
  const project = await fixture();
  await seedProjects(project.profile, project.database);
  await seedCheckout(project);
  const web = startHost({ ...project, assets: resolve("dist") });
  const opened: [string, boolean][] = [];
  const host = startHost({
    ...project,
    assets: resolve("dist"),
    open: async () => true,
    openWorktree: () => ({}),
    openRecent: (folder, create) => opened.push([folder, create]),
  });
  const browser = await chromium.launch();
  try {
    const page = await browser.newPage({
      viewport: { width: 1550, height: 824 },
      reducedMotion: "reduce",
    });
    await page.goto(web.url);
    await page.locator(".we-input").first().waitFor();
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
    await verifyPickerPreferences(page);
    assert.deepEqual(opened.at(-1), [await realpath(join(project.profile, "orbit-tools")), true]);
    await page.setViewportSize({ width: 360, height: 520 });
    await page.getByTitle("Menu", { exact: true }).click();
    await page.getByRole("menuitem", { name: "Help" }).hover();
    const box = await page.getByRole("menu", { name: "Help" }).boundingBox();
    assert(box && box.x >= 0 && box.x + box.width <= 360);
    await page.mouse.click(100, 400);
    await page.getByRole("menu").waitFor({ state: "hidden" });
    console.log("Navigation passed in Chromium with three isolated projects and a linked worktree");
  } finally {
    await browser.close();
    host.close();
    web.close();
    await rm(project.profile, { recursive: true, force: true });
  }
}
