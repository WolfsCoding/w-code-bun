// Run after build:web. Scheduled tasks end to end with the fake CLI and a clock this script moves:
// a task made in Settings runs on time in its own project, by hand, not while it is off or all
// tasks are paused, not in an archived project, and not twice when the host restarts in the slot.
// Screenshots go to the folder given, or artifacts/scheduled-tasks.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { callOverRequests, tip } from "@w-code/testing/ui";
import { createThread } from "../../../src/app/state";
import { startHost } from "@w-code/server";
import type { TaskClock } from "@w-code/server/tasks/tasks";
import { runAgentWith } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/scheduled-tasks");
await mkdir(shots, { recursive: true });
const project = await fixture();
const comet = join(await realpath(project.profile), "comet");
await mkdir(comet, { recursive: true });
await Bun.write(join(comet, "README.md"), "# Comet\n");
{
  using db = new Database(project.database);
  const { project: _, ...launch } = createThread("codex", { project: "" });
  db.run("INSERT INTO projects VALUES (?,?)", [
    comet,
    JSON.stringify({
      threads: [{ ...launch, title: "Plan the launch" }],
      current: null,
      installed: [],
      theme: "midnight",
      fontSize: 13,
      wordWrap: false,
    }),
  ]);
}

// Monday, 09:00 in Berlin. Nothing moves the time but `advance`.
const minute = 60000;
const start = Date.parse("2026-03-02T08:00:00Z");
const world = { time: start };
const timers = new Set<{ at: number; run: () => void }>();
function flush() {
  for (const timer of [...timers]) if (timer.at <= world.time && timers.delete(timer)) timer.run();
}
const clock: TaskClock = {
  now: () => world.time,
  zone: () => "Europe/Berlin",
  after(ms, run) {
    const timer = { at: world.time + ms, run };
    timers.add(timer);
    if (ms <= 0) setImmediate(flush);
    return () => timers.delete(timer);
  },
};

const prompt = "Summarise what changed yesterday";
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
// What the fake CLI does with a turn: answer, or start and never finish.
let mode: "usage" | "hang" = "usage";
const hung = Promise.withResolvers<void>();
const turns: { prompt: string; cwd: string; access: string; provider: string }[] = [];
const open = () =>
  startHost({
    database: project.database,
    assets: repoPath("dist"),
    clock,
    run: (input, emit) => {
      const { prompt, cwd, access, provider } = input;
      turns.push({ prompt, cwd, access, provider });
      if (mode === "hang") hung.resolve();
      return runAgentWith(input, emit, [process.execPath, fake, provider, mode]);
    },
  });
let host = open();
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
  await callOverRequests(page);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.clock.setFixedTime(world.time);
  await page.goto(host.url);

  /** Moves the host and the page to a minute after the start, and runs the timers that are due. */
  async function advance(minutes: number) {
    world.time = start + minutes * minute;
    await page.clock.setFixedTime(world.time);
    flush();
  }
  const bar = page.locator(".threadbar");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const option = (name: string) => page.getByRole("option", { name, exact: true });
  const rows = (title: string) => bar.locator("[data-thread]").filter({ hasText: title });
  const task = (name: string) => settings.locator(".pref-row").filter({ hasText: name });
  const runs = (name: string) => settings.getByRole("list", { name: "Recent runs of " + name });
  const status = (name: string, text: string) =>
    task(name).locator(".st-status").filter({ hasText: text }).waitFor();
  /** What the host holds, asked through the page. */
  const stored = () =>
    page.evaluate(async () => {
      const response = await fetch("/api/tasks", {
        method: "POST",
        headers: {
          authorization: "Bearer " + sessionStorage.getItem("session"),
          "Content-Type": "application/json",
        },
        body: "[]",
      });
      return (await response.json()) as { tasks: { name: string; runs: { outcome: string }[] }[] };
    });
  const outcomes = async (name: string) =>
    (await stored()).tasks.find((item) => item.name === name)?.runs.map((run) => run.outcome);
  async function tasksPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Scheduled tasks").click();
    await settings.getByText("Pause all scheduled tasks", { exact: true }).first().waitFor();
  }
  async function closeSettings() {
    await button("Close").click();
    await settings.waitFor({ state: "detached" });
  }
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function theme(name: "Light" | "Dark") {
    await button("Appearance").click();
    await button(name).click();
    await page.locator(`.workbench[data-theme="${name === "Light" ? "light" : "midnight"}"]`).waitFor();
  }

  // Opening the two project folders made no task. Comet gets its own permission mode.
  await rows("Plan the launch").waitFor();
  assert.deepEqual((await stored()).tasks, []);
  await page.keyboard.press("Control+,");
  await button("Threads").click();
  await settings.getByLabel("Project scope", { exact: true }).click();
  await option("comet").click();
  const overridden = page.waitForResponse(
    (response) => response.url().endsWith("/api/preferences") && response.ok(),
  );
  await settings.getByLabel("Permissions", { exact: true }).click();
  await option("Auto-accept edits").click();
  await overridden;
  await tasksPage();
  await settings.getByText("No scheduled tasks", { exact: true }).waitFor();
  await shot("01-empty-dark");

  // A new task starts with its project's permission mode. Full access says what it means when
  // nobody is watching.
  await button("Add task").click();
  const dialog = page.getByRole("dialog", { name: "Add scheduled task" });
  const mode1 = dialog.getByLabel("Permission mode", { exact: true });
  const warning = dialog.getByRole("note").filter({ hasText: "Nobody is watching" });
  const pick = async (name: string) => {
    await dialog.getByLabel("Project", { exact: true }).click();
    await option(name).click();
  };
  await pick("orbit");
  assert.equal(await mode1.getAttribute("value"), "full-access");
  await warning.getByText("gets the MCP servers that are on for this project").waitFor();
  await dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await dialog.getByRole("alert").getByText("Enter a name.").waitFor();
  await dialog.getByLabel("Name", { exact: true }).fill("Morning digest");
  await dialog.getByLabel("Prompt", { exact: true }).fill(prompt);
  await dialog.getByLabel("Minute", { exact: true }).click();
  await option("30").click();
  await dialog
    .getByText("Next run Mon, Mar 2, 9:30 AM (in 30 min). Times are in Europe/Berlin.")
    .waitFor();
  await shot("02-dialog-full-access-dark");
  await pick("comet");
  assert.equal(await mode1.getAttribute("value"), "auto-accept-edits");
  assert.equal(await warning.count(), 0);
  assert.equal(await dialog.locator("select, input[type=time], input[type=date]").count(), 0);
  await dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await task("Morning digest").getByText("Daily at 9:30 AM · comet").waitFor();
  await status("Morning digest", "Next run Mon, Mar 2, 9:30 AM (in 30 min)");
  await closeSettings();

  // Nothing runs early. On time, the host starts the turn in Comet and the thread shows up.
  await advance(29);
  assert.deepEqual(await outcomes("Morning digest"), []);
  assert.deepEqual(turns, []);
  await advance(30);
  await rows("Morning digest").getByLabel("Started by a schedule").waitFor();
  assert.equal(await rows("Morning digest").locator(".tb-heading > .clip").textContent(), "comet");
  await rows("Morning digest").click();
  await page.locator(".chat-user, .message").filter({ hasText: prompt }).first().waitFor();
  await page
    .locator(".answer")
    .filter({ hasText: "prompt=" + prompt })
    .waitFor();
  assert.deepEqual(turns, [{ prompt, cwd: comet, access: "auto-accept-edits", provider: "codex" }]);
  await tip(page, "Select agent and model").click();
  await page.getByRole("button", { name: "Permissions: Auto-accept edits" }).waitFor();
  await page.keyboard.press("Escape");
  await shot("03-thread-dark");
  assert.deepEqual(turns, [{ prompt, cwd: comet, access: "auto-accept-edits", provider: "codex" }]);

  // The page tells the next run and the last one, and links the run to its thread.
  await tasksPage();
  await status("Morning digest", "Next run Tue, Mar 3, 9:30 AM (in 1 d) · Last run just now: Completed");
  await task("Morning digest").getByText("Recent runs", { exact: true }).click();
  assert.equal(await runs("Morning digest").getByRole("listitem").count(), 1);
  await shot("04-page-dark");

  // One call for the scheduler's news fails. Pausing answers the call that was waiting, and the
  // page's next one is the one cut off. It asks again, so the next run's thread still shows up.
  const cut = Promise.withResolvers<void>();
  await page.route(
    "**/api/taskEvents",
    async (route) => {
      await route.abort();
      cut.resolve();
    },
    { times: 1 },
  );
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status("Morning digest", "Paused");
  await cut.promise;
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status("Morning digest", "Next run Tue, Mar 3, 9:30 AM");

  // Run now starts another thread at once and leaves the schedule alone.
  await button("Run Morning digest now").click();
  await runs("Morning digest").getByText("Run by hand. Completed").waitFor();
  await rows("Morning digest").nth(1).waitFor();
  assert.equal(await rows("Morning digest").count(), 2);
  assert.equal(turns.length, 2);
  await status("Morning digest", "Next run Tue, Mar 3, 9:30 AM");
  const scheduled = runs("Morning digest").getByRole("listitem").last();
  await scheduled.getByRole("button", { name: "Open thread", exact: true }).click();
  await settings.waitFor({ state: "detached" });
  await page
    .locator(".answer")
    .filter({ hasText: "prompt=" + prompt })
    .waitFor();
  assert.equal(
    await bar.locator("[data-thread].current").filter({ hasText: "Morning digest" }).count(),
    1,
  );

  // A task that is off waits for nothing, and its slot passes without a run.
  await tasksPage();
  await settings.getByLabel("Run Morning digest on its schedule", { exact: true }).click();
  await status("Morning digest", "Off");
  assert.equal(timers.size, 0);
  await advance(24 * 60 + 30);
  assert.deepEqual(await outcomes("Morning digest"), ["completed", "completed"]);
  assert.equal(turns.length, 2);

  // The same while all tasks are paused. Back on, the slot that passed is recorded as missed.
  await settings.getByLabel("Run Morning digest on its schedule", { exact: true }).click();
  await status("Morning digest", "Next run Wed, Mar 4, 9:30 AM");
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status("Morning digest", "Paused");
  assert.equal(timers.size, 0);
  await advance(48 * 60 + 90);
  assert.deepEqual(await outcomes("Morning digest"), ["completed", "completed"]);
  await settings.getByLabel("Pause all scheduled tasks", { exact: true }).click();
  await status(
    "Morning digest",
    "Skipped: W Code was closed or scheduled tasks were paused at that time.",
  );
  await status("Morning digest", "Next run Thu, Mar 5, 9:30 AM");
  assert.equal(turns.length, 2);

  // A task in an archived project records why it did not run. Removing a task asks first.
  await button("Add task").click();
  await dialog.getByLabel("Name", { exact: true }).fill("Orbit sweep");
  await dialog.getByLabel("Prompt", { exact: true }).fill("Look for dead code");
  await pick("orbit");
  await dialog.getByLabel("Repeat", { exact: true }).click();
  await option("At an interval").click();
  await dialog.getByLabel("Interval", { exact: true }).fill("15");
  await dialog.getByLabel("Interval unit", { exact: true }).click();
  await option("minutes").click();
  await dialog.getByRole("button", { name: "Add task", exact: true }).click();
  await dialog.waitFor({ state: "detached" });
  await task("Orbit sweep").getByText("Every 15 minutes · orbit").waitFor();
  await button("Projects").click();
  await settings.locator(".pj-pick").getByText("orbit", { exact: true }).click();
  const archive = settings
    .getByLabel("Settings content")
    .getByRole("button", { name: "Archive", exact: true });
  await archive.click();
  await button("Unarchive").waitFor();
  await tasksPage();
  await advance(48 * 60 + 105);
  await status("Orbit sweep", "Last run just now: Skipped: The project is archived.");
  assert.equal(turns.length, 2);
  assert.equal(await rows("Orbit sweep").count(), 0);
  await button("Remove Orbit sweep").click();
  const confirm = page.getByRole("alertdialog");
  await confirm.getByText("Remove “Orbit sweep”?").waitFor();
  await confirm.getByRole("button", { name: "Remove task", exact: true }).click();
  await task("Orbit sweep").waitFor({ state: "detached" });
  await button("Projects").click();
  await button("Unarchive").click();
  await archive.waitFor();

  // Tasks and their runs survive a reload. The light theme, for the screenshots.
  await theme("Light");
  await page.reload();
  await rows("Morning digest").first().waitFor();
  await tasksPage();
  await status("Morning digest", "Next run Thu, Mar 5, 9:30 AM");
  await task("Morning digest").getByText("Recent runs", { exact: true }).click();
  assert.deepEqual(
    (await runs("Morning digest").locator(".st-outcome").allTextContents()).map((text) => text.trim()),
    [
      "Skipped: W Code was closed or scheduled tasks were paused at that time.",
      "Run by hand. Completed",
      "Completed",
    ],
  );
  assert.equal(await runs("Morning digest").getByRole("button", { name: "Open thread" }).count(), 2);
  await shot("05-page-light");
  await button("Edit Morning digest").click();
  const editing = page.getByRole("dialog", { name: "Edit scheduled task" });
  assert.equal(await editing.getByLabel("Name", { exact: true }).inputValue(), "Morning digest");
  assert.equal(await editing.getByLabel("Minute", { exact: true }).getAttribute("value"), "30");
  await editing.getByLabel("Permission mode", { exact: true }).click();
  await option("Full access").click();
  await editing.getByRole("note").filter({ hasText: "Nobody is watching" }).waitFor();
  await shot("06-dialog-full-access-light");
  await editing.getByRole("button", { name: "Cancel", exact: true }).click();
  await editing.waitFor({ state: "detached" });
  await closeSettings();
  await rows("Morning digest").first().click();
  await page
    .locator(".answer")
    .filter({ hasText: "prompt=" + prompt })
    .waitFor();
  await shot("07-thread-light");

  // The host stops while Thursday's run is working and starts again in the same slot. The run
  // is not started a second time, and its thread is there once.
  mode = "hang";
  await advance(72 * 60 + 30);
  await rows("Morning digest").nth(2).waitFor();
  // The row shows while the workspace is prepared, before the agent is asked.
  await hung.promise;
  assert.equal(turns.length, 3);
  assert.deepEqual(await outcomes("Morning digest"), ["running", "skipped", "completed", "completed"]);
  await page.goto("about:blank");
  await host.close();
  mode = "usage";
  host = open();
  await advance(72 * 60 + 32);
  await page.goto(host.url);
  await rows("Morning digest").nth(2).waitFor();
  assert.equal(await rows("Morning digest").count(), 3);
  assert.equal(await rows("Morning digest").getByLabel("Started by a schedule").count(), 3);
  await tasksPage();
  await status(
    "Morning digest",
    "Next run Fri, Mar 6, 9:30 AM (in 1 d) · Last run 2 min ago: Interrupted: W Code closed during this run.",
  );
  await advance(72 * 60 + 35);
  assert.deepEqual(await outcomes("Morning digest"), [
    "interrupted",
    "skipped",
    "completed",
    "completed",
  ]);
  assert.equal(turns.length, 3);
  assert.equal(await rows("Morning digest").count(), 3);

  assert.deepEqual(errors, []);
  console.log(
    "Scheduled tasks passed: no task from opening folders, the project's permission mode and the Full access warning in the dialog, a run on time in the right project with its prompt and mode, Run now, a task that is off, all tasks paused and the missed slot after, a skip for an archived project, removing a task, a reload, both themes, and a host restart in the slot without a second run.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
