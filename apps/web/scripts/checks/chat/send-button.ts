// Run after build:web. The send button and its keys: stopping, going on with a stopped turn, what
// Ctrl does while a turn runs, the queue from the keyboard, the length limit, permissions that
// differ from the default, and the keys of the model picker. No provider is contacted.
// Screenshots go to the folder given, or artifacts/send-button.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/send-button");
await mkdir(shots, { recursive: true });
const project = await fixture();
await realpath(project.root);

const asked: string[] = [];
let ended = Promise.withResolvers<void>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const text = input.prompt.split("Current request:\n").at(-1)!;
    asked.push(text === CONTINUE_PROMPT ? "going on" : text);
    emit({ type: "session", value: "session" });
    emit({ type: "text", value: "On it: " + asked.at(-1) });
    if (!text.startsWith("Hold")) return;
    await new Promise<void>((done) => input.signal.addEventListener("abort", () => done()));
    // An agent takes a moment to stop.
    await ended.promise;
    input.signal.throwIfAborted();
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const queue = chat.locator(".chat-queue");
  const button = (name: string) => chat.getByRole("button", { name, exact: true });
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text });
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(text: string, key = "Enter") {
    await input.fill(text);
    await input.press(key);
  }

  // Holding Ctrl shows what Ctrl+click would do.
  await send("Hold the release");
  const stop = button("Stop agent");
  await stop.waitFor();
  await input.fill("Add tests");
  await button("Steer message").waitFor();
  await page.keyboard.down("Control");
  await button("Queue message").waitFor();
  await shot("ctrl");
  await page.keyboard.up("Control");
  await button("Steer message").waitFor();
  await input.press("Control+Enter");
  await send("Update the docs", "Control+Enter");
  await queue.getByText("2 queued", { exact: true }).waitFor();

  // Alt+Up at the start of the message box takes the last one back.
  await input.fill("my draft");
  await input.press("Alt+ArrowUp");
  assert.equal(await draftOf(input), "my draft");
  await input.press("Home");
  await input.press("Alt+ArrowUp");
  assert.equal(await draftOf(input), "Update the docs");
  await input.press("End");
  await page.keyboard.type(" too");
  await input.press("Enter");
  assert.equal(await draftOf(input), "my draft");
  await queue.getByText("Update the docs too", { exact: true }).waitFor();
  await input.fill("");

  // Stop says that it is stopping until the turn is over.
  await stop.click();
  assert.equal(await stop.getAttribute("data-tip"), "Stopping…");
  assert.ok(await stop.isDisabled());
  await shot("stopping");
  ended.resolve();
  ended = Promise.withResolvers();
  await stop.waitFor({ state: "detached" });

  // The empty box goes on with the stopped turn, and its end sends the queue.
  const resume = button("Resume thread");
  await resume.waitFor();
  await shot("resume");
  assert.equal(asked.length, 1);
  await resume.click();
  await answer("Update the docs too").waitFor();
  assert.deepEqual(asked, ["Hold the release", "going on", "Add tests", "Update the docs too"]);
  await button("Send message").waitFor();
  assert.ok(await button("Send message").isDisabled());

  // Enter in the empty box does the same.
  await send("Hold the changelog");
  await stop.click();
  ended.resolve();
  await resume.waitFor();
  await input.press("Enter");
  await answer("going on").nth(1).waitFor();
  assert.deepEqual(asked.slice(4), ["Hold the changelog", "going on"]);

  // Ctrl+Shift+Enter sends the first queued message, also with a draft in the box.
  ended = Promise.withResolvers();
  await send("Hold the tag");
  await send("Name the tag", "Control+Enter");
  await queue.getByText("1 queued", { exact: true }).waitFor();
  await stop.click();
  ended.resolve();
  await resume.waitFor();
  await input.fill("my draft");
  await input.press("Control+Shift+Enter");
  await answer("Name the tag").waitFor();
  assert.equal(await draftOf(input), "my draft");
  assert.equal(await queue.count(), 0);

  // A message has a limit.
  await input.fill("a".repeat(120_001));
  await chat.getByRole("alert").getByText("1 characters over the limit of 120,000").waitFor();
  assert.ok(await button("Send message").isDisabled());
  await input.fill("");

  // An existing thread keeps the shortcut without a button in the composer.
  const permissions = chat.locator(".chat-permission");
  assert.equal(await permissions.count(), 0);
  await input.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Supervised" }).click();
  assert.equal(await permissions.count(), 0);
  await input.press("Control+Shift+A");
  await page.getByRole("menuitemradio", { name: "Supervised", checked: true }).waitFor();
  await shot("permissions");
  await page.getByRole("menuitemradio", { name: "Full access" }).click();
  assert.equal(await permissions.count(), 0);

  // The model picker: Ctrl+Shift+Down goes to the next provider, Ctrl and a number picks.
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const pressed = picker.getByRole("toolbar", { name: "Providers" }).locator('[aria-pressed="true"]');
  await input.click();
  await page.keyboard.press("Control+Shift+M");
  await picker.waitFor();
  assert.equal(await pressed.getAttribute("aria-label"), "Codex");
  await page.keyboard.press("Control+Shift+ArrowDown");
  assert.equal(await pressed.getAttribute("aria-label"), "Claude Code");
  await page.keyboard.down("Control");
  await picker.locator("kbd").first().waitFor();
  await shot("picker-numbers");
  const second = await picker.getByRole("option").nth(1).locator(".clip").first().innerText();
  await page.keyboard.press("Digit2");
  await page.keyboard.up("Control");
  await chat.locator("button.model").getByText(second).waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  // The reasoning levels have a shortcut of their own.
  await page.keyboard.press("Control+Alt+R");
  await picker.locator('[role="radio"]:focus').waitFor();
  await shot("effort");
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });

  assert.deepEqual(errors, []);
  console.log("The send button, the queue keys and the picker keys work. Screenshots: " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 }).catch(() => {});
}
