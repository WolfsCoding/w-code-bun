// Run after build:web. Threads that go on after the app closed during their turn, and after a
// usage limit resets. No provider is contacted. Screenshots go to the folder given, or artifacts/resume.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { draftOf } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { CONTINUE_PROMPT } from "@w-code/contracts/transcript";
import { repoPath } from "@w-code/testing/repo";

const HOUR = 3_600_000;
const shots = resolve(process.argv[2] ?? "artifacts/resume");
await mkdir(shots, { recursive: true });
const project = await fixture();
await realpath(project.root);

const runs: RunInput[] = [];
const last = () => runs.at(-1)!;
const start = () =>
  startHost({
    database: project.database,
    assets: repoPath("dist"),
    run: async (input, emit) => {
      runs.push(input);
      const asked = input.prompt.split("\n").at(-1)!;
      emit({ type: "session", value: input.sessionId ?? "session-" + input.provider });
      emit({ type: "status", value: "running" });
      if (asked === "Ask first") await input.ask?.({ id: "r", name: "Bash", detail: "bun test" });
      if (asked.startsWith("Limit")) {
        const resetsAt = asked === "Limit without a time" ? undefined : Date.now() + HOUR;
        emit({ type: "limit", value: { window: "5-hour", resetsAt } });
        throw Error("You have reached your usage limit.");
      }
      emit({ type: "text", value: "On it: " + (asked === CONTINUE_PROMPT ? "going on" : asked) });
      if (asked === "Work on it")
        await new Promise<void>((done) =>
          input.signal.addEventListener("abort", () => done(), { once: true }),
        );
      input.signal.throwIfAborted();
    },
  });
let host = start();

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.clock.install();
  await page.emulateMedia({ reducedMotion: "reduce" });

  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const answer = (text: string) => chat.locator(".answer").filter({ hasText: text });
  const button = (name: string) => chat.getByRole("button", { name, exact: true });
  const running = () => button("Stop agent").waitFor();
  const idle = () => button("Stop agent").waitFor({ state: "detached" });
  const thread = (name: string) =>
    page.locator(".threadbar").getByRole("button", { name, exact: true }).click();
  const notice = chat.locator(".chat-limit");
  const snoozed = page.locator(".threadbar .tb-toggle", { hasText: "Snoozed" });
  const continued = chat.getByRole("separator").filter({ hasText: "Continued where it left off" });
  const saved = () =>
    page.waitForResponse((response) => response.url().endsWith("/api/persist") && response.ok());
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }
  async function restart() {
    await host.close();
    host = start();
    await page.goto(host.url);
  }
  async function flip(name: string, picture?: string) {
    await input.waitFor();
    await page.keyboard.press("Control+,");
    const dialog = page.getByRole("dialog", { name: "Settings" });
    await dialog.getByRole("button", { name: name === "Continue threads after restarts" ? "Maintenance" : "Threads", exact: true }).click();
    const written = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
    await dialog.getByLabel(name, { exact: true }).click();
    await written;
    if (picture) await shot(picture);
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
  }

  // One thread works and one waits for an approval while the app closes. Only the first goes on.
  await page.goto(host.url);
  await thread("Add keyboard shortcuts");
  await send("Ask first");
  await chat.getByText("bun test").waitFor();
  await thread("Improve project search");
  await send("Work on it");
  await answer("On it: Work on it").waitFor();
  const kept = saved();
  await input.fill("A draft for later");
  await kept;
  await restart();
  await thread("Improve project search");
  await answer("On it: going on").waitFor();
  await idle();
  assert.equal(await continued.count(), 1);
  assert.equal(await chat.getByText("Continue where you left off", { exact: false }).count(), 0);
  assert.equal(await draftOf(input), "A draft for later");
  assert.equal(runs.length, 3);
  assert.equal(last().prompt, CONTINUE_PROMPT);
  assert.equal(last().sessionId, "session-" + last().provider);
  await shot("restarted");
  await thread("Add keyboard shortcuts");
  await chat.getByText("Interrupted when the workspace closed.", { exact: false }).waitFor();
  assert.equal(await continued.count(), 0);

  // Closed again, the thread that finished stays as it is.
  await restart();
  await thread("Improve project search");
  await answer("On it: going on").waitFor();
  assert.equal(runs.length, 3);

  await flip("Resume after usage limits");
  await flip("Snooze until limits reset");

  // A usage limit: the thread is snoozed until the reset and then goes on by itself.
  await send("Limit with a time");
  await notice.getByText("Usage limit reached (5-hour)").waitFor();
  await notice.getByText("Resumes", { exact: false }).waitFor();
  await chat.getByText("Usage limit reached. Retry after", { exact: false }).waitFor();
  await snoozed.waitFor();
  await shot("limit");
  assert.equal(runs.length, 4);
  await page.clock.fastForward(HOUR + 60_000);
  await continued.nth(1).waitFor();
  await idle();
  await snoozed.waitFor({ state: "detached" });
  await notice.waitFor({ state: "detached" });
  assert.equal(runs.length, 5);
  assert.equal(last().prompt, CONTINUE_PROMPT);
  assert.equal(last().sessionId, "session-" + last().provider);

  // Woken and cancelled, it waits for the user.
  await page.clock.setSystemTime(Date.now());
  await send("Limit with a time");
  await button("Wake now").click();
  await snoozed.waitFor({ state: "detached" });
  await button("Cancel auto-resume").click();
  await notice.getByText(/^Resets /).waitFor();
  await button("Snooze until reset").waitFor();
  await shot("limit-woken");
  await page.clock.fastForward(HOUR + 60_000);
  await button("Resume now").waitFor();
  assert.equal(runs.length, 6);
  await button("Resume now").click();
  await continued.nth(2).waitFor();
  await idle();
  assert.equal(runs.length, 7);

  await send("Limit without a time");
  await notice.getByText("Reset time unavailable; retry manually").waitFor();
  await button("Resume now").waitFor();
  assert.equal(await snoozed.count(), 0);

  // With the settings off, nothing happens until the user asks.
  await page.clock.setSystemTime(Date.now());
  await flip("Resume after usage limits");
  await flip("Snooze until limits reset", "setting");
  await thread("Improve project search");
  await send("Limit with a time");
  await button("Resume at reset").waitFor();
  await button("Snooze until reset").waitFor();
  assert.equal(await snoozed.count(), 0);

  // With the setting for restarts off, a thread that was cut short stays stopped.
  await flip("Continue threads after restarts");
  await send("Work on it");
  await running();
  await answer("On it: Work on it").nth(1).waitFor();
  const stopped = runs.length;
  await restart();
  await thread("Improve project search");
  await chat.getByText("Interrupted when the workspace closed.", { exact: false }).last().waitFor();
  assert.equal(runs.length, stopped);
  assert.equal(await continued.count(), 3);

  assert.deepEqual(errors, []);
  console.log("Threads went on after a restart and after a usage limit, and only when they should.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
