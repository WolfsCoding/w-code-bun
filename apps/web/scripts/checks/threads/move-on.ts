// Run after build:web. Ctrl+Enter sends and moves on: from a thread to the next one in the list,
// from the last one to a new thread, and from a new thread to another new one while the first
// starts in the background. While a turn runs it keeps its other meaning. No provider is contacted.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { runAgentWith } from "@w-code/agents";
import { startHost } from "@w-code/server";
import type { Thread } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve("artifacts/move-on");
await mkdir(shots, { recursive: true });
const project = await fixture();
const db = new Database(project.database);
const row = db.query<{ root: string; data: string }, []>("SELECT root, data FROM projects").get()!;
const saved: { threads: Thread[] } = JSON.parse(row.data);
for (const thread of saved.threads)
  if (!thread.messages.length)
    thread.messages = [
      { role: "user", text: "Where were we?" },
      { role: "assistant", text: "Ready to go on." },
    ];
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), row.root]);
db.close();
const prompts: string[] = [];
let hold: Promise<void> | undefined;
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  async run(input, emit) {
    prompts.push(input.prompt.split("Current request:\n").at(-1)!);
    await hold;
    const cli = repoPath("packages/agents/src/fixtures/fake-cli.ts");
    await runAgentWith(input, emit, [process.execPath, cli, input.provider, "ok"]);
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const info = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json: info });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);

  const composer = page.getByLabel("Message agent");
  const title = page.locator(".chat-head strong");
  const rows = page.locator(".threadbar .tb-open");
  const current = page.locator('.threadbar [aria-current="page"]');
  const send = page.getByRole("button", { name: "Send message", exact: true });
  const focused = () => composer.evaluate((node) => node === document.activeElement);
  const shot = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const names = () => rows.evaluateAll((all) => all.map((row) => row.getAttribute("aria-label")!));

  await rows.first().waitFor();
  const listed = await names();
  assert(listed.length >= 4, listed.join(", "));
  await rows.first().click();
  await title.getByText(listed[0], { exact: true }).waitFor();

  // The next thread is the one that followed before the message moved this one.
  await composer.fill("First message");
  await send.hover();
  await page.getByRole("tooltip").getByText("open next thread").waitFor();
  await shot("tooltip");
  await composer.press("Control+Enter");
  await title.getByText(listed[1], { exact: true }).waitFor();
  assert(await focused(), "The message box of the next thread has the cursor");
  assert.equal(await draftOf(composer), "");
  await page.keyboard.type("Second message");
  await shot("next");
  await send.click({ modifiers: ["Control"] });
  await title.getByText(listed[2], { exact: true }).waitFor();
  assert(await focused());

  // The last thread leads to a new one instead of back to the top.
  // A working thread is listed below the others, so both have to be done first.
  for (const name of listed.slice(0, 2))
    await rows
      .and(page.getByLabel(name, { exact: true }))
      .getByText("Done")
      .waitFor();
  const last = (await names()).at(-1)!;
  await rows.last().click();
  await title.getByText(last, { exact: true }).waitFor();
  await composer.fill("Last message");
  await composer.press("Control+Enter");
  await page.locator(".chat-intro").waitFor();
  assert(await focused());

  // A new thread starts in the background and leaves an empty one behind it.
  const before = await rows.count();
  let release = () => {};
  hold = new Promise((done) => (release = done));
  await page.keyboard.type("Background work");
  await send.hover();
  await page.getByRole("tooltip").getByText("in the background").waitFor();
  await composer.press("Control+Enter");
  await page.getByText("Started in the background.").waitFor();
  await page.locator(".chat-intro").waitFor();
  assert.equal(await draftOf(composer), "");
  assert(await focused());
  assert.equal(await rows.count(), before + 1);
  assert.equal(await current.count(), 0, "The new thread is not on the list yet");
  await shot("background");

  // In the thread that works, Ctrl+Enter still queues or steers and stays.
  await rows.filter({ hasText: "Background work" }).click();
  await page.getByRole("button", { name: "Stop agent" }).waitFor();
  await composer.fill("And this too");
  await composer.press("Control+Enter");
  await page.locator(".chat-queue").getByText("And this too").waitFor();
  assert.equal(await page.locator(".chat-intro").count(), 0);
  release();
  hold = undefined;
  await page.locator(".answer").filter({ hasText: "And this too" }).waitFor();
  for (const text of ["First message", "Second message", "Last message", "Background work"])
    assert(prompts.includes(text), text + " was sent");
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
console.log("Send and move on passed. Screenshots: " + shots);
