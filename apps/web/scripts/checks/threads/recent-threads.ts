// Run after build:web. The recent threads: a tap of the shortcut goes back to the last thread, a
// hold shows the list, and Tab, Enter, Escape, the pointer and letting go of Ctrl do what they say.
// The message box keeps the focus meanwhile. Switch Thread lists by last visit too.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/recent-threads");
await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({ database: project.database, assets: repoPath("dist"), run: async () => {} });
const bindings = { recentThread: "Ctrl+Tab", previousRecentThread: "Ctrl+Shift+Tab" };
const bound = await fetch(host.origin + "/api/preferences", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify(["device", { bindings }]),
});
assert(bound.ok);
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = page.locator(".threadbar .tb-open");
  const title = page.locator(".chat-head strong");
  const list = page.locator(".recent-threads");
  const options = list.getByRole("option");
  const picked = list.locator('[role="option"][aria-selected="true"] .clip').first();
  const on = (name: string) => title.getByText(name, { exact: true }).waitFor();
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const visit = async (name: string) => {
    await page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
    await on(name);
  };
  await rows.first().waitFor();
  const names = await rows.evaluateAll((all) => all.map((row) => row.getAttribute("aria-label")!));
  const [one, two, three] = names;
  for (const name of [three, two, one]) await visit(name);

  // Two taps go there and back.
  await page.keyboard.press("Control+Tab");
  await on(two);
  await page.keyboard.press("Control+Tab");
  await on(one);
  await page.keyboard.press("Control+Shift+Tab");
  await on(three);
  await visit(two);
  await visit(one);

  // Holding shows the list, in the order of the visits and then of the last activity.
  await page.getByLabel("Message agent").focus();
  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await list.waitFor();
  assert.deepEqual((await options.locator("span.clip").allInnerTexts()).slice(0, 3), [one, two, three]);
  assert.equal(await options.count(), names.length);
  await options.first().getByText("Current").waitFor();
  assert.equal(await picked.innerText(), two);
  await shot("list");
  await page.keyboard.press("Tab");
  assert.equal(await picked.innerText(), three);
  await page.keyboard.press("Shift+Tab");
  assert.equal(await picked.innerText(), two);
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await page.keyboard.up("Control");
  await on(one);
  assert(await page.getByLabel("Message agent").evaluate((node) => node === document.activeElement));

  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await page.keyboard.press("Tab");
  await list.waitFor();
  await page.keyboard.up("Control");
  await on(three);
  await list.waitFor({ state: "detached" });

  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await list.waitFor();
  await options.filter({ hasText: names[3] }).click();
  await on(names[3]);
  await page.keyboard.up("Control");
  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await list.waitFor();
  await page.mouse.click(20, 700);
  await list.waitFor({ state: "detached" });
  await page.keyboard.up("Control");
  await on(names[3]);

  // A page covers the thread, so a tap goes back to it.
  await page.getByRole("button", { name: "Issues", exact: true }).click();
  await page.locator(".issues-page").waitFor();
  await page.keyboard.press("Control+Tab");
  await page.locator(".issues-page").waitFor({ state: "detached" });
  await on(names[3]);

  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Type a command" });
  await palette.getByRole("combobox").fill("Switch Thread");
  await page.keyboard.press("Enter");
  const threads = page.getByRole("dialog", { name: "Switch thread" });
  assert.deepEqual((await threads.locator('[role="option"] .clip').allInnerTexts()).slice(0, 3), [
    names[3],
    three,
    one,
  ]);
  await page.keyboard.press("Escape");

  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await page.setViewportSize({ width: 620, height: 700 });
  await page.keyboard.down("Control");
  await page.keyboard.press("Tab");
  await list.waitFor();
  await shot("light-narrow");
  await page.keyboard.press("Enter");
  await on(three);
  await page.keyboard.up("Control");
  assert.deepEqual(errors, []);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
console.log("Recent threads passed. Screenshots: " + shots);
