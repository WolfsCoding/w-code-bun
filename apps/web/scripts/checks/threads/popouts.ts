// Run after build:web. Shows a thread in a window of its own, with pages in place of the desktop's
// windows. Screenshots go to the folder given, or artifacts/popouts.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium, type Page } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/popouts");
await mkdir(shots, { recursive: true });
const project = await fixture();
const release = Promise.withResolvers<void>();
const runs: RunInput[] = [];
const windows = new Map<string, Page>();
let mainShown = 0;
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1550, height: 824 },
  reducedMotion: "reduce",
});
context.setDefaultTimeout(5000);
const errors: string[] = [];
context.on("weberror", (error) => errors.push(error.error().message));
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  popouts: {
    async open(thread, path) {
      const existing = windows.get(thread);
      if (existing) return existing.bringToFront();
      const page = await context.newPage();
      windows.set(thread, page);
      page.on("close", () => windows.delete(thread));
      await page.setViewportSize({ width: 760, height: 860 });
      await page.goto(host.origin + path);
    },
    close: (thread) => void windows.get(thread)?.close(),
    setTitle: () => {},
    showMain: () => void mainShown++,
  },
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "status", value: "running" });
    if (input.prompt.endsWith("Work on it")) {
      emit({ type: "text", value: "Starting" });
      const { allow } = await input.ask!({ id: "tests", name: "Bash", detail: "bun test" });
      emit({ type: "text", value: allow ? " the tests" : " nothing" });
      await release.promise;
      emit({ type: "text", value: " and finished." });
    } else {
      emit({ type: "text", value: "Answer " + runs.length + ".\n\nSee [the tags](src/project.ts)." });
    }
  },
});
try {
  const main = await context.newPage();
  await main.goto(host.url);
  await main.getByRole("complementary", {name: "Threads"}).waitFor();
  await main.keyboard.press("Control+,");
  await main.getByRole("button", {name:"Labs",exact:true}).click();
  await main.getByRole("switch", {name:"Thread pop-out windows",exact:true}).click();
  await main.keyboard.press("Escape");
  const composer = (page: Page) => page.getByRole("textbox", { name: "Message agent" });
  const text = (page: Page, value: string) =>
    page.locator(".agent-chat").getByText(value, { exact: true }).first();
  const row = main.locator(".threadbar").getByText("Improve project search").first();
  const placeholder = main.getByText("This thread is in its own window");
  const saved = (value: string) =>
    main.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") && !!response.request().postData()?.includes(value),
    );
  async function popOut() {
    const opened = context.waitForEvent("page");
    await row.click({ button: "right" });
    await main.getByRole("menuitem", { name: "Pop Out into Window" }).click();
    const page = await opened;
    await composer(page).waitFor();
    await placeholder.waitFor();
    return page;
  }

  await composer(main).fill("Half a");
  let popped = await popOut();
  assert(!popped.url().includes("#"), "the address keeps the session's token");
  assert.equal(await popped.title(), "Improve project search");
  assert.equal(await popped.locator(".threadbar").count(), 0);
  assert.equal(await draftOf(composer(popped)), "Half a");
  await popped.getByText("It trims the query and checks").waitFor();
  await main.screenshot({ path: join(shots, "1-main.png") });
  await popped.screenshot({ path: join(shots, "2-window.png") });

  // Typing fast loses nothing, though every key goes to the main window and back.
  await composer(popped).press("End");
  await composer(popped).pressSequentially(" message typed quickly in its own window");
  assert.equal(await draftOf(composer(popped)), "Half a message typed quickly in its own window");
  await composer(popped).press("Enter");
  await text(popped, "Answer 1.").waitFor();
  assert(runs[0].prompt.endsWith("Half a message typed quickly in its own window"));
  assert.equal(await draftOf(composer(popped)), "");

  // The main window can rename it and work elsewhere.
  await row.click({ button: "right" });
  await main.getByRole("menuitem", { name: "Rename Thread" }).click();
  await main.getByLabel("Thread title").fill("Search ignores case");
  await main.getByLabel("Thread title").press("Enter");
  await popped.waitForFunction(() => document.title === "Search ignores case");
  const renamed = main.locator(".threadbar").getByText("Search ignores case").first();
  await main.locator(".threadbar").getByText("Refine dark mode").first().click();
  await composer(main).fill("Hello");
  await composer(main).press("Enter");
  await text(main, "Answer 2.").waitFor();
  assert.equal(await popped.getByText("Answer 2.").count(), 0);
  // Its answer was read in its own window.
  assert.equal(await main.locator(".threadbar").getByText("Done").count(), 1);

  // A file goes on to the editor next to its thread in the main window.
  const shownBefore = mainShown;
  await popped.locator(".chat-log").getByText("the tags").click();
  await popped.locator(".chat-viewer").getByRole("button", { name: "Open in editor" }).click();
  await placeholder.waitFor();
  await main.locator(".tab.active", { hasText: "project.ts" }).waitFor();
  assert.equal(mainShown, shownBefore + 1);

  // Reloading either page finds the other one again, with a turn that is still running.
  await composer(popped).fill("Work on it");
  const running = saved("Work on it");
  await composer(popped).press("Enter");
  await text(popped, "Starting").waitFor();
  await running;
  await main.reload();
  await placeholder.waitFor();
  await popped.reload();
  await text(popped, "Starting").waitFor();
  await popped.getByRole("button", { name: "Stop turn" }).waitFor();
  await popped.getByRole("button", { name: "Approve", exact: true }).click();
  await text(popped, "Starting the tests").waitFor();
  await composer(popped).fill("Kept");
  await main.screenshot({ path: join(shots, "3-running.png") });

  // Closing the window gives the thread back, with its turn and its draft.
  await popped.close();
  await placeholder.waitFor({ state: "detached" });
  await text(main, "Starting the tests").waitFor();
  assert.equal(await draftOf(composer(main)), "Kept");
  release.resolve();
  await text(main, "Starting the tests and finished.").waitFor();

  const reopened = context.waitForEvent("page");
  await renamed.click({ button: "right" });
  await main.getByRole("menuitem", { name: "Pop Out into Window" }).click();
  popped = await reopened;
  await text(popped, "Starting the tests and finished.").waitFor();
  assert.equal(await draftOf(composer(popped)), "Kept");
  await main.getByRole("button", { name: "Bring back here" }).click();
  await placeholder.waitFor({ state: "detached" });
  assert(popped.isClosed());

  // Only the main window saves, so nothing the other threads did is lost.
  const kept = saved("Saved once");
  await composer(main).fill("Saved once");
  await kept;
  await main.reload();
  await composer(main).waitFor();
  assert.equal(await draftOf(composer(main)), "Saved once");
  await main.locator(".threadbar").getByText("Refine dark mode").first().click();
  await text(main, "Answer 2.").waitFor();
  assert.deepEqual(errors, []);
  console.log("Pop-out windows work. Screenshots: " + shots);
} catch (error) {
  for (const [i, page] of context.pages().entries())
    await page.screenshot({ path: join(shots, `failed-${i}.png`) });
  throw error;
} finally {
  release.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
