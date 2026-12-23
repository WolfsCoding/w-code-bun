// Run after build:web. Usage counts made-up Claude Code and Codex sessions run in a terminal, and
// a turn of the app only once, though the CLI logs it as well.
// Screenshots go to the folder given, or artifacts/outside-usage.
import { chromium } from "playwright";
import { appendFile, mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { startHost } from "../packages/host";
import { codex, lines, logTotals, sessionLogsAt } from "../packages/agents/fixtures/session-logs";

const shots = resolve(process.argv[2] ?? "artifacts/outside-usage");
await mkdir(shots, { recursive: true });
const project = await fixture();
const orbit = await realpath(project.root);
const logs = await sessionLogsAt(await realpath(project.profile), orbit, Date.now());
const log = join(logs.codex[0], "2026", "02", "rollout-app.jsonl");
let turns = 0;
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  logs,
  prices: async () => ({}),
  // Like Codex, it logs the turn in the user's own folder and reports the session's total.
  run: async (_, emit) => {
    turns++;
    emit({ type: "session", value: "app-session" });
    emit({ type: "text", value: "Answer " + turns });
    const now = Date.now();
    await Bun.write(
      log,
      lines(codex.meta("app-session", orbit, now), codex.turn(now), codex.total(now, [900, 100])),
    );
    emit({ type: "usage", value: { input: 900, output: 100 } });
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
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);

  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const segment = (group: string, name: string) =>
    usage.getByRole("group", { name: group }).getByRole("button", { name, exact: true });
  const totalIs = (tokens: number) =>
    usage.locator('.us-total[data-tip="' + tokens.toLocaleString("en-US") + ' tokens"]').waitFor();
  const rows = async () =>
    (await usage.locator(".us-table tbody tr").allInnerTexts()).map((text) => text.split(/\s*\n\s*|\t/));
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  const close = async () => {
    await page.keyboard.press("Escape");
    await usage.waitFor({ state: "detached" });
  };

  await page
    .locator(".threadbar")
    .getByRole("button", { name: "Improve project search", exact: true })
    .click();
  await page.getByLabel("Message agent").waitFor();
  await page.keyboard.press("Control+u");
  await segment("Usage metric", "Tokens").click();
  await totalIs(logTotals.all);
  await usage.getByText("0 turns · 0 threads · 5 sessions outside W Code", { exact: true }).waitFor();
  await segment("Usage breakdown", "Thread").click();
  const listed = await rows();
  console.log(listed);
  await shot("01-outside");
  await close();

  // The turn adds its 1,000 tokens once. A later request in that session came from a terminal.
  await page.getByLabel("Message agent").fill("Count me once");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator(".answer").filter({ hasText: "Answer 1" }).waitFor();
  await page.keyboard.press("Control+u");
  await totalIs(logTotals.all + 1000);
  const refresh = usage.getByRole("button", { name: "Refresh usage", exact: true });
  await refresh.click();
  await usage.locator('button[aria-label="Refresh usage"][aria-busy="false"]').waitFor();
  await totalIs(logTotals.all + 1000);
  await appendFile(log, lines(codex.total(Date.now() + 1000, [1500, 150])));
  await refresh.click();
  await totalIs(logTotals.all + 1650);
  await usage.getByText("1 turn · 1 thread · 6 sessions outside W Code", { exact: true }).waitFor();
  await shot("02-after-a-turn");
  await close();

  // Turned off, only the app's own turns count.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Maintenance", exact: true }).click();
  const toggle = settings.getByLabel("Usage outside W Code", { exact: true });
  await toggle.scrollIntoViewIfNeeded();
  await shot("03-setting");
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await toggle.click();
  assert((await saved).ok());
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+u");
  await totalIs(1000);
  assert.equal(await usage.getByText("outside W Code").count(), 0);
  assert.deepEqual(errors, []);
  console.log("Outside usage passed.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
