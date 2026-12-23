// Run after build:web. Scheduled tasks that continue one thread, with an agent this script plays
// and a clock it moves: a run in a thread the user picked, a run that waits for the user's turn and
// their queue, a message sent at the moment a run starts, a reload during a run, an archived thread
// and a deleted one. No CLI is started. Screenshots go to the folder given, or
// artifacts/automation.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { movableClock } from "./movableClock";
import { startHost } from "../packages/host";
import type { RunInput } from "../packages/agents";

const shots = resolve(process.argv[2] ?? "artifacts/automation");
await mkdir(shots, { recursive: true });
const project = await fixture();
// Monday, 09:00 in Berlin.
const minute = 60000;
const start = Date.parse("2026-03-02T08:00:00Z");
const world = movableClock(start, "Europe/Berlin");

const digest = "Summarise what changed since the last run";
const asked = (input: RunInput) => input.prompt.split("Current request:\n").at(-1)!;
type Turn = { input: RunInput; answer: (text?: string) => void };
const turns: Turn[] = [];
const arrivals = new Set<() => void>();
/** Resolves with the turn number `index` once the host has started it. */
async function turn(index: number) {
  while (turns.length <= index) await new Promise<void>((resolve) => arrivals.add(resolve));
  return turns[index];
}
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  clock: world.clock,
  async run(input, emit) {
    const answered = Promise.withResolvers<string>();
    turns.push({ input, answer: (text = "Answer to: " + asked(input)) => answered.resolve(text) });
    for (const arrive of arrivals) arrive();
    arrivals.clear();
    emit({ type: "session", value: input.sessionId ?? "session-" + turns.length });
    input.signal.addEventListener("abort", () => answered.reject(Error("Stopped")), { once: true });
    emit({ type: "text", value: await answered.promise, startsMessage: true });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    colorScheme: "dark",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const info = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json: info });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(world.time);
  await page.goto(host.url);

  async function advance(minutes: number) {
    await page.clock.setFixedTime(start + minutes * minute);
    world.advance(start + minutes * minute);
  }
  const bar = page.locator(".threadbar");
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const option = (name: string) => page.getByRole("option", { name, exact: true });
  const row = (title: string) => bar.locator("[data-thread]").filter({ hasText: title });
  const task = (name: string) => settings.locator(".pref-row").filter({ hasText: name });
  const status = (name: string, text: string) =>
    task(name).locator(".st-status").filter({ hasText: text }).waitFor();
  const asks = () => chat.locator(".chat-user .chat-bubble").allInnerTexts();
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text }).last().waitFor();
  const idle = () => chat.getByRole("button", { name: "Stop agent" }).waitFor({ state: "detached" });
  const queue = chat.locator(".chat-queue");
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function tasksPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Scheduled tasks").click();
    await settings.getByText("Pause all scheduled tasks", { exact: true }).first().waitFor();
  }
  async function closeSettings() {
    await button("Close").click();
    await settings.waitFor({ state: "detached" });
  }

  // The dialog offers the project's threads and shows the mode the chosen one runs with.
  await row("Improve project search").waitFor();
  const threads = await bar.locator("[data-thread]").count();
  await tasksPage();
  await button("Add task").click();
  const dialog = page.getByRole("dialog", { name: "Add scheduled task" });
  const choose = async (label: string, name: string) => {
    await dialog.getByLabel(label, { exact: true }).click();
    await option(name).click();
  };
  await dialog.getByLabel("Name", { exact: true }).fill("Search digest");
  await dialog.getByLabel("Prompt", { exact: true }).fill(digest);
  await choose("Destination", "One thread, continuing the conversation");
  await dialog.getByText("The first run starts a thread. Later runs continue that").waitFor();
  await choose("Thread", "Improve project search");
  await dialog.getByText("Deleting the thread also deletes this task.").waitFor();
  assert.equal(await dialog.getByLabel("Permission mode", { exact: true }).count(), 0);
  await dialog.getByText(/, with Codex, as set in the thread\./).waitFor();
  await choose("Repeat", "At an interval");
  await dialog.getByLabel("Interval", { exact: true }).fill("30");
  await choose("Interval unit", "minutes");
  await dialog.getByText("Destination", { exact: true }).scrollIntoViewIfNeeded();
  await shot("01-destination-dark");
  await dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await task("Search digest")
    .getByText("Every 30 minutes · orbit · Continues “Improve project")
    .waitFor();
  await closeSettings();

  // The run adds a turn to that thread and starts no other one. The next one has its session.
  const before = await asks();
  await advance(30);
  const first = await turn(0);
  assert.match(first.input.prompt, /^Earlier conversation for context:/);
  first.answer();
  await answer("Answer to: " + digest);
  assert.deepEqual(await asks(), [...before, digest]);
  await advance(60);
  const second = await turn(1);
  assert.equal(second.input.sessionId, "session-1");
  assert.equal(second.input.prompt, digest);
  second.answer("Nothing changed.");
  await answer("Nothing changed.");
  assert.equal(await bar.locator("[data-thread]").count(), threads);

  // While the user's turn runs, the run waits, and so it does behind the follow-up they queued.
  await idle();
  await input.fill("Look at the tests");
  await input.press("Enter");
  const third = await turn(2);
  await advance(90);
  await tasksPage();
  await status("Search digest", "Waiting: The thread is busy. This run starts when it is free.");
  await shot("02-waiting-dark");
  await closeSettings();
  const queued = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes('"text":"Then the docs"'),
  );
  await input.fill("Then the docs");
  await input.press("Enter");
  await queue.getByText("Then the docs").waitFor();
  await queued;
  third.answer();
  const fourth = await turn(3);
  assert.equal(asked(fourth.input), "Then the docs");
  fourth.answer();
  const fifth = await turn(4);
  assert.equal(fifth.input.prompt, digest);
  await chat.getByRole("button", { name: "Stop agent" }).waitFor();
  fifth.answer("Tests and docs changed.");
  await answer("Tests and docs changed.");
  assert.deepEqual((await asks()).slice(-3), ["Look at the tests", "Then the docs", digest]);

  // A message sent before the page knows of the run is not lost. It follows that run.
  await idle();
  const news = Promise.withResolvers<void>();
  await page.route("**/api/taskEvents", async (route) => {
    const response = await route.fetch();
    await news.promise;
    await route.fulfill({ response });
  });
  // The call that is already open is answered with the pause, and the held one follows it.
  await tasksPage();
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status("Search digest", "Paused");
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status("Search digest", "Next run");
  await closeSettings();
  await advance(120);
  const sixth = await turn(5);
  assert.equal(sixth.input.prompt, digest);
  await input.fill("Sent at the same moment");
  await input.press("Enter");
  await queue.getByText("Sent at the same moment").waitFor();
  assert.equal(turns.length, 6);
  news.resolve();
  await chat.getByRole("button", { name: "Stop agent" }).waitFor();
  await page.unroute("**/api/taskEvents");
  await shot("03-queued-behind-run-dark");
  sixth.answer("Still nothing.");
  const seventh = await turn(6);
  assert.equal(seventh.input.prompt, "Sent at the same moment");
  seventh.answer();
  await answer("Answer to: Sent at the same moment");
  assert.deepEqual((await asks()).slice(-2), [digest, "Sent at the same moment"]);
  assert.equal(await chat.getByText("This thread is already working").count(), 0);

  // A reload during a run shows its turn once and goes on with it.
  await idle();
  await advance(150);
  const eighth = await turn(7);
  await chat.getByRole("button", { name: "Stop agent" }).waitFor();
  const shown = await asks();
  await page.reload();
  await chat.getByRole("button", { name: "Stop agent" }).waitFor();
  assert.deepEqual(await asks(), shown);
  eighth.answer("Back again.");
  await answer("Back again.");
  assert.deepEqual(await asks(), shown);
  assert.equal(turns.length, 8);

  // A run in a settled thread brings it back to the active ones.
  await idle();
  const settle = async () => {
    await row("Improve project search").click({ button: "right" });
    await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
    await row("Improve project search").waitFor({ state: "detached" });
  };
  await row("Refine dark mode").click();
  await settle();
  await advance(180);
  const ninth = await turn(8);
  await row("Improve project search").waitFor();
  ninth.answer();
  await bar.locator('[data-status="Working"]').waitFor({ state: "detached" });

  // An archived thread gets no run. Deleting it deletes the task.
  await settle();
  await bar.locator(".tb-toggle").filter({ hasText: "Settled" }).click();
  await row("Improve project search").hover();
  const archived = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes('"archivedAt":'),
  );
  await bar.locator(".tb-row:hover").getByLabel("Archive Thread").click();
  await archived;
  await advance(210);
  await tasksPage();
  await status("Search digest", "Skipped: The thread is archived.");
  await shot("04-archived-dark");
  assert.equal(turns.length, 9);
  await button("Archive").click();
  await settings.getByRole("button", { name: /^Delete.*Improve project search/ }).click();
  await page
    .getByRole("alertdialog")
    .getByRole("button", { name: /^Delete/ })
    .click();
  await button("Scheduled tasks").click();
  await settings.getByText("No scheduled tasks", { exact: true }).waitFor();

  assert.deepEqual(errors, []);
  console.log(
    "Automation passed: a task that continues the user's thread in its session, a run that waits for the user's turn and their follow-up, a message sent as a run starts, a reload during a run, an archived thread and a deleted one.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
