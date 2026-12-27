// Run after build:web. Asks in side chats while the thread's agent keeps working. Screenshots go
// to the folder given, or artifacts/side-chats.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { choose, draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/side-chats");
await mkdir(shots, { recursive: true });
const project = await fixture();
const release = Promise.withResolvers<void>();
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "status", value: "running" });
    const session = input.forkSession ? "copy-" + runs.length : (input.sessionId ?? "main");
    emit({ type: "session", value: session });
    if (input.prompt.endsWith("Add tests for it")) {
      emit({ type: "text", value: "Writing the tests now." });
      await release.promise;
      emit({ type: "text", value: " All tests pass." });
    } else if (input.prompt.endsWith("Hello")) emit({ type: "text", value: "Hi." });
    else emit({ type: "text", value: "A tag is a short label on a project, such as `maps`." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const main = page.getByRole("textbox", { name: "Message agent" });
  const side = page.getByRole("complementary", { name: "Side chat" });
  const question = side.getByRole("textbox", { name: "Message side chat" });
  const rows = page.locator(".threadbar");

  await main.fill("Hello");
  await main.press("Enter");
  await page.getByText("Hi.", { exact: true }).first().waitFor();
  await main.fill("Add tests for it");
  await main.press("Enter");
  await page.locator("p", { hasText: "Writing the tests now." }).first().waitFor();

  // The question goes to a copy of the session while the first turn runs on.
  await main.fill("/side What is a tag?");
  await main.press("Enter");
  await side.locator("p", { hasText: "A tag is a short label" }).waitFor();
  assert.equal(await draftOf(main), "");
  const asked = runs[2];
  assert.deepEqual([asked.sessionId, asked.forkSession], ["main", true]);
  assert(asked.prompt.startsWith("You are in a side chat") && asked.prompt.endsWith("What is a tag?"));
  assert(await page.getByRole("button", { name: "Stop agent" }).isVisible());
  assert.equal(await rows.getByText("What is a tag?").count(), 0);
  await page.screenshot({ path: join(shots, "1-beside.png") });

  // Both searches stay local to their conversation, including their highlights.
  await question.press("Control+f");
  const sideFind = side.getByRole("textbox", { name: "Find in thread" });
  await sideFind.fill("short label");
  await side.getByText("1/1", { exact: true }).waitFor();
  await main.press("Control+f");
  const mainFind = page.locator(".right .chat-find input");
  await mainFind.fill("Writing the tests");
  await page.waitForFunction(() => CSS.highlights.get("chat-find-active")?.size === 2);
  await mainFind.press("Escape");
  await page.waitForFunction(() => CSS.highlights.get("chat-find-active")?.size === 1);
  await sideFind.press("Escape");
  assert.ok(await question.evaluate((node) => node === document.activeElement));

  await question.fill("And where is it used?");
  await question.press("Enter");
  await side.getByText("And where is it used?").waitFor();
  await side.locator("p", { hasText: "A tag is a short label" }).nth(1).waitFor();
  assert.deepEqual([runs[3].sessionId, runs[3].prompt], ["copy-3", "And where is it used?"]);

  await side.getByRole("button", { name: "Add to chat" }).click();
  await page.getByRole("button", { name: /^Side chat · What is a tag/ }).waitFor();
  await side.getByRole("button", { name: "Close side chat" }).click();
  await side.waitFor({ state: "detached" });

  // An unused one leaves nothing behind. The used one is found again in the header.
  await page.getByRole("button", { name: "Side chats" }).click();
  await page.getByRole("menuitem", { name: "New Side Chat" }).click();
  await side.getByText("This chat knows the thread so far.").waitFor();
  assert(await question.evaluate((node) => node === document.activeElement));
  await page.screenshot({ path: join(shots, "2-new.png") });
  await side.getByRole("button", { name: "Close side chat" }).click();
  await page.getByRole("button", { name: "Side chats" }).click();
  await page.screenshot({ path: join(shots, "3-list.png") });
  assert.equal(await page.getByRole("menuitemradio").count(), 1);
  await page.getByRole("menuitemradio", { name: /What is a tag/ }).click();
  await side.getByText("And where is it used?").waitFor();

  release.resolve();
  await page.locator("p", { hasText: "All tests pass." }).first().waitFor();
  assert(!(await side.innerText()).includes("All tests pass."));
  // The added answers go along with the thread's next message.
  await main.fill("Use that");
  await main.press("Enter");
  await page.getByText("Use that", { exact: true }).first().waitFor();
  await page
    .locator(".agent-chat")
    .filter({ hasText: "Use that" })
    .locator(".chat-log p", { hasText: "A tag is a short label" })
    .waitFor();
  const used = runs.at(-1)!;
  assert.equal(used.sessionId, "main");
  assert(used.prompt.includes("Question:\nWhat is a tag?") && used.prompt.includes("A tag is a short"));

  // A modified click moves this conversation into the main view without changing the preference.
  const openSide = async (how: { button?: "middle"; modifiers?: ["Control"] } = {}) => {
    await page.getByRole("button", { name: "Side chats" }).click();
    await page.getByRole("menuitemradio", { name: /What is a tag/ }).click(how);
  };
  await openSide({ modifiers: ["Control"] });
  await page.locator(".right").getByText("And where is it used?").waitFor();
  await main.waitFor({ state: "detached" });
  await side.getByRole("button", { name: "Close side chat" }).click();
  await main.waitFor();

  const dialog = page.getByRole("dialog", { name: "Settings" });
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: "Chat", exact: true }).click();
  assert.deepEqual(await dialog.locator(".pref-page h2").allTextContents(), [
    "Composer",
    "Follow-ups",
    "Subagents and side chats",
    "File links",
    "Opening threads",
    "Activity",
    "Screen reader",
  ]);
  await dialog.getByRole("button", { name: "Advanced", exact: true }).click();
  assert.equal(await dialog.locator(".pref-row").count(), 11);
  const target = dialog.getByLabel("Open subagents and side chats in");
  assert.equal(await target.getAttribute("value"), "panel");
  await choose(target, "main");
  await dialog.getByText(/middle-click opens it in the side panel instead/).waitFor();
  const shortcut = dialog.getByLabel("Send shortcut", { exact: true });
  await choose(shortcut, "mod-enter-multiline");
  await dialog.getByText(/Enter for single-line prompts/).waitFor();
  await choose(shortcut, "mod-enter");
  await dialog.getByText(/Press Ctrl \+ Shift \+ Enter to do the opposite/).waitFor();
  await dialog.locator("#pref-sendShortcut h3 button").click();
  await dialog.getByText(/Press Ctrl \+ Enter to do the opposite/).waitFor();
  await page.screenshot({ path: join(shots, "chat-settings.png") });
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await openSide();
  await page.locator(".right").getByText("And where is it used?").waitFor();
  await side.getByRole("button", { name: "Close side chat" }).click();
  await openSide({ button: "middle" });
  await page.locator(".side-chat").getByText("And where is it used?").waitFor();

  // A small window has no room for both, so the side chat covers the thread.
  await page.setViewportSize({ width: 900, height: 700 });
  await page.screenshot({ path: join(shots, "4-small.png") });
  await page.setViewportSize({ width: 1550, height: 824 });

  await side.getByRole("button", { name: "Delete side chat" }).click();
  await page.getByRole("alertdialog").getByRole("button", { name: "Delete" }).click();
  await side.waitFor({ state: "detached" });
  await page.getByRole("button", { name: "Ask in a side chat" }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Side chats work. Screenshots: " + shots);
} finally {
  release.resolve();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
