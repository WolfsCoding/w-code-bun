// Run after build:web. Ctrl+Shift+T brings back the tabs closed last, files and pages of the built-in
// browser, in their thread and where they were read. It still does after the app starts again.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/reopen-tab");
await mkdir(shots, { recursive: true });
const project = await fixture();
const site = Bun.serve({
  port: 0,
  fetch: () =>
    new Response("<title>Atlas</title><h1>Maps for everyone</h1>", {
      headers: { "content-type": "text/html" },
    }),
});
const start = () =>
  startHost({
    database: project.database,
    assets: repoPath("dist"),
    browser: join(project.profile, "browser"),
    run: async () => {},
  });
let host = start();
const browser = await chromium.launch();
const errors: string[] = [];
async function open() {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  await page.locator(".threadbar .tb-open").first().waitFor();
  return page;
}
const tabsOf = (page: Page) => page.locator(".editor-pane .tab");
const tab = (page: Page, name: string) => tabsOf(page).filter({ hasText: name });
const code = (page: Page) => page.getByRole("textbox", { name: /Code editor/ });
const closeTab = (page: Page, name: string) => tab(page, name).click({ button: "middle" });
const reopen = (page: Page) => page.keyboard.press("Control+Shift+T");
const go = async (page: Page, name: string) => {
  await page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
  await page.locator(".chat-head strong").getByText(name, { exact: true }).waitFor();
};
const shot = (page: Page, name: string) =>
  page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
/** The next save that holds `count` closed tabs. */
const saved = (page: Page, count: number) =>
  page.waitForResponse((response) => {
    if (!response.url().endsWith("/api/persist")) return false;
    const [state] = response.request().postDataJSON();
    return state.closedTabs?.length === count;
  });
try {
  let page = await open();
  await code(page).focus();
  await page.keyboard.press("Control+Home");
  for (let i = 0; i < 9; i++) await page.keyboard.press("ArrowDown");
  await page.locator("footer").getByText("10:1", { exact: true }).waitFor();

  // Both files, then back in the opposite order, the second one at the line it was left on.
  await closeTab(page, "search.ts");
  await closeTab(page, "project.ts");
  await tabsOf(page).first().waitFor({ state: "detached" });
  await reopen(page);
  await tab(page, "project.ts").waitFor();
  await reopen(page);
  await tab(page, "search.ts").waitFor();
  await page.locator("footer").getByText("10:1", { exact: true }).waitFor();
  assert.equal(await tabsOf(page).count(), 2);
  await reopen(page);
  assert.equal(await tabsOf(page).count(), 2);
  await shot(page, "files");

  // A page of the browser.
  await page.keyboard.press("Control+Shift+J");
  const pane = page.getByRole("region", { name: "Browser", exact: true });
  await pane.getByRole("textbox").first().fill(site.url.href);
  await pane.getByRole("textbox").first().press("Enter");
  const atlas = (of: Page) => of.getByRole("tab", { name: "Atlas", exact: true });
  await atlas(page).waitFor();
  await pane.getByRole("button", { name: "Close Atlas" }).click();
  await atlas(page).waitFor({ state: "detached" });
  await reopen(page);
  await atlas(page).waitFor();
  await shot(page, "browser");
  await pane.getByRole("button", { name: "Close Atlas" }).click();
  await atlas(page).waitFor({ state: "detached" });
  await pane.getByRole("button", { name: "Hide browser" }).click();

  // From another thread and after a restart: first the file closed last, then the page.
  const stored = saved(page, 2);
  await closeTab(page, "search.ts");
  await go(page, "Refine dark mode");
  assert((await stored).ok());
  await page.close();
  await host.close();
  host = start();
  page = await open();
  await page.locator(".chat-head strong").getByText("Refine dark mode").waitFor();
  await page.getByRole("button", { name: "Issues", exact: true }).click();
  await page.locator(".issues-page").waitFor();
  await reopen(page);
  await page.locator(".chat-head strong").getByText("Improve project search").waitFor();
  await tab(page, "search.ts").waitFor();
  await page.locator("footer").getByText("10:1", { exact: true }).waitFor();

  await page.keyboard.press("Control+Shift+P");
  const palette = page.getByRole("dialog", { name: "Type a command" });
  await palette.getByRole("combobox").fill("Reopen Closed");
  await palette.getByRole("option", { name: /Reopen Closed Tab/ }).waitFor();
  await shot(page, "palette");
  await page.keyboard.press("Enter");
  await atlas(page).waitFor();
  await shot(page, "restarted");

  assert.deepEqual(errors, []);
  console.log("Reopen tab check passed. Screenshots: " + shots);
} catch (error) {
  for (const page of browser.contexts().flatMap((context) => context.pages()))
    await shot(page, "failed").catch(() => {});
  throw error;
} finally {
  await browser.close();
  await host.close();
  await site.stop(true);
  await rm(project.profile, { recursive: true, force: true, maxRetries: 10, retryDelay: 300 });
}
