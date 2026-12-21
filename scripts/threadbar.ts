// Run after "bun run build:web". Set WCB_THREADBAR_SHOTS for optional captures of the Orbit fixture.
import assert from "node:assert/strict";
import { join, resolve } from "node:path";
import { rm } from "node:fs/promises";
import { chromium } from "playwright";
import { createThread } from "../apps/workbench/state";
import type { State } from "../packages/protocol";
import { startHost } from "../packages/host";
import { fixture } from "./fixture";

const project = await fixture();
const finish = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async (_input, emit) => {
    emit({ type: "status", value: "running" });
    await finish.promise;
    emit({ type: "text", value: "All keyboard tests passed." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(4000);
  const shots = process.env.WCB_THREADBAR_SHOTS;
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  let scenario: "empty" | "sample" | "saved" | "reference" = "empty";
  let original: State | undefined;
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    original ??= structuredClone(data.state as State);
    if (scenario !== "saved") data.state = structuredClone(original);
    const state: State = data.state;
    const [main, second, third, fourth, fifth] = state.threads;
    if (scenario === "empty") {
      const starter = createThread("codex");
      state.threads = [starter];
      state.current = starter.id;
    } else if (scenario === "reference") {
      main.title = "Can you make search ignore case and extra spaces? Include tags in the results too.";
      main.unread = true;
      main.pinned = false;
      state.threads = [main];
    } else if (scenario === "sample") {
      second.provider = "claude";
      third.draft = "Please add timeline filters";
      fourth.messages = [{ role: "error", text: "The color test failed" }];
      fourth.unread = true;
      fifth.unread = true;
      const settled = Array.from({ length: 14 }, (_, i) => ({
        ...createThread("codex"),
        title: "Release checklist " + (i + 1),
        settled: true,
        settledAt: Date.now() - (i + 1) * 3600000,
      }));
      state.threads.push(...settled);
    }
    await route.fulfill({ response, json: { ...data, providers: { codex: true, claude: true } } });
  });
  const bar = page.locator(".threadbar");
  const search = bar.getByRole("searchbox");
  const row = (name: string) => bar.getByRole("button", { name, exact: true });
  const option = (name: string) =>
    bar.getByText(name, { exact: true }).and(bar.locator(".tb-menu button"));
  const current = bar.locator(".current .tb-title");
  const first = "Improve project search",
    second = "Add keyboard shortcuts",
    third = "Build the activity feed";
  const restart = async () => {
    await page.reload();
    await bar.waitFor();
    await bar.locator(".current").waitFor();
    await page.evaluate(() => document.fonts.ready);
  };
  await page.goto(host.url);
  await row("New Thread in orbit").waitFor();
  await shot("empty");
  await row("New Thread in orbit").click();
  await page.getByLabel("Message agent").and(page.locator(":focus")).waitFor();
  scenario = "reference";
  await restart();
  await shot("matched");
  scenario = "sample";
  await restart();
  scenario = "saved";
  await shot("workbench");
  const style = (selector: string, property: string) =>
    bar
      .locator(selector)
      .first()
      .evaluate((el, key) => getComputedStyle(el).getPropertyValue(key), property);
  assert.equal(await style(".current", "background-color"), "rgba(255, 255, 255, 0.11)");
  assert.equal(await style(".current .tb-title", "font-weight"), "500");
  assert.equal(await style(".current .tb-title", "font-size"), "14px");
  assert.equal(await style(".current", "height"), "66px");
  assert.equal(await style(".tb-heading", "line-height"), "18px");
  assert.equal(await style(".tb-search input", "font-size"), "13px");
  assert(await bar.locator(".tb-list").evaluate((node) => node.scrollWidth === node.clientWidth));
  assert.equal(await bar.getByLabel("Unsent draft").count(), 1);
  assert.equal(await bar.locator('[data-status="Done"]').count(), 1);
  assert.equal(await bar.locator('[data-status="Failed"]').count(), 1);
  await row(second).hover();
  assert.equal(await style(".tb-row:hover", "background-color"), "rgba(255, 255, 255, 0.08)");
  assert.equal(await style(".tb-row:hover .tb-tools", "opacity"), "1");
  await shot("hover");
  await row(second).click({ button: "right" });
  await shot("context");
  await option("Pin").click();
  assert.equal(await bar.locator('[data-section="Pinned"]').count(), 2);
  await bar.getByText("Undo").click();
  assert.equal(await bar.locator('[data-section="Pinned"]').count(), 1);
  await row(second).click({ modifiers: ["Control"] });
  await row(third).click({ modifiers: ["Shift"] });
  assert.equal(await bar.locator(".tb-selected").count(), 2);
  await row(third).click({ button: "right" });
  await option("Settle").click();
  assert.equal(await bar.locator(".tb-toggle").textContent(), "Settled16");
  await page.keyboard.press("Control+z");
  await row(second).waitFor();
  await search.fill("checklist");
  assert.equal(await bar.locator(".tb-open").count(), 10);
  await bar.getByText("Show 4 more").click();
  assert.equal(await bar.locator(".tb-open").count(), 14);
  await shot("long-list");
  await row("Release checklist 1").hover();
  await bar.locator(".tb-row:hover").getByTitle("Archive Thread").click();
  assert.equal(await bar.locator('[data-section="Archived"]').count(), 1);
  await bar.getByText("Undo").click();
  assert.equal(await bar.locator('[data-section="Archived"]').count(), 0);
  await search.fill("no results for this");
  await bar.getByText("No matching threads").waitFor();
  await search.fill("timeline filters");
  await search.press("ArrowDown");
  assert(await row(third).evaluate((el) => el === document.activeElement));
  await search.press("Escape");
  await search.press("ArrowDown");
  await page.keyboard.press("End");
  await page.keyboard.press("Home");
  await page.keyboard.press("ArrowDown");
  assert(await row(second).evaluate((el) => el === document.activeElement));
  await page.keyboard.press("Enter");
  await page.getByLabel("Message agent").fill("Run keyboard tests");
  await page.getByTitle("Send message", { exact: true }).click();
  await bar.locator('[data-status="Working"]').waitFor();
  await row(first).click();
  await page.mouse.move(600, 150);
  await shot("working");
  finish.resolve();
  await bar.locator('[data-status="Done"]').nth(1).waitFor();
  await row(second).hover();
  await bar.locator(".tb-row:hover").getByTitle("Snooze Thread").click();
  await option("In 1 hour").click();
  await bar.getByText("Snoozed", { exact: true }).first().waitFor();
  await bar.locator(".tb-toggle").filter({ hasText: "Snoozed" }).click();
  await row(second).hover();
  await bar.locator(".tb-row:hover").getByTitle("Wake Thread").click();
  await row(second).click({ button: "right" });
  await option("Rename Thread").click();
  const rename = bar.getByLabel("Thread title");
  await rename.fill("Keyboard navigation");
  await rename.press("Enter");
  const renamed = "Keyboard navigation";
  await row(renamed).waitFor();
  await row(renamed).click({ button: "right" });
  await option("Sort by Creation Date").click();
  // The drop targets for Pinned and Active appear when dragging starts.
  await row(third).hover();
  await page.mouse.down();
  const source = (await row(third).boundingBox())!;
  await page.mouse.move(source.x + 20, source.y + 8, { steps: 5 });
  await bar.locator(".tb-zone").first().waitFor();
  const destination = (await row(renamed).boundingBox())!;
  await page.mouse.move(destination.x + 40, destination.y + 3, { steps: 8 });
  const persisted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: State["threads"][number]) => t.title === third && t.order === 0),
  );
  await page.mouse.up();
  assert.equal(await bar.locator('[data-section="Active"] .tb-title').first().innerText(), third);
  assert((await persisted).ok());
  await restart();
  assert.equal(await bar.locator('[data-section="Active"] .tb-title').first().innerText(), third);
  await row(renamed).click({ button: "right" });
  await option("Project Folders").click();
  await bar.locator(".tb-members").waitFor();
  await shot("folders");
  await bar.locator(".tb-group .tb-toggle").click();
  assert.equal(await row(third).count(), 0);
  await bar.locator(".tb-group .tb-toggle").click();
  await page.keyboard.press("Control+Shift+]");
  assert.equal(await current.innerText(), third);
  await page.keyboard.press("Control+Shift+p");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Active");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Alt+Shift+p");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Pinned");
  await page.keyboard.press("Control+Shift+s");
  assert.equal(await bar.locator(".current").getAttribute("data-section"), "Settled");
  await page.keyboard.press("Control+z");
  await page.setViewportSize({ width: 830, height: 660 });
  await search.fill("orbit");
  await shot("narrow-search");
  assert(await bar.evaluate((node) => node.scrollWidth === node.clientWidth));
  assert(await bar.locator(".tb-list").evaluate((node) => node.scrollWidth === node.clientWidth));
  await search.press("Escape");
  await page.evaluate(() => {
    for (const action of ["pulls", "issues"])
      window.addEventListener("wcb:open-" + action, () => (document.body.dataset[action] = "received"));
  });
  await row("Pull Requests").click();
  await row("Issues").click();
  assert.deepEqual(
    await page.evaluate(() => [document.body.dataset.pulls, document.body.dataset.issues]),
    ["received", "received"],
  );
  assert.deepEqual(errors, []);
  console.log(
    "Threadbar passed: W Midnight, empty, search, focus, multi-select, undo, snooze, live status, rename, drag, persistence, project folders, shortcuts, narrow width, forge events.",
  );
} finally {
  finish.resolve();
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
