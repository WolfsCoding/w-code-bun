// The built workbench in Chromium on a throwaway profile, with a clock the script moves and an agent
// it plays. No CLI is started. Screenshots go to the folder given, or artifacts/<name>.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { movableClock } from "./movableClock";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import type { ForgeOptions } from "@w-code/forges";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { repoPath } from "./repo";

// Monday, 09:00 in Berlin.
const start = Date.parse("2026-03-02T08:00:00Z");
type Turn = { input: RunInput; answer: (text?: string) => void; fail: (reason: string) => void };
export const asked = (input: RunInput) => input.prompt.split("Current request:\n").at(-1)!;

async function open(name: string, forges?: ForgeOptions) {
  const shots = resolve(process.argv[2] ?? "artifacts/" + name);
  await mkdir(shots, { recursive: true });
  const project = await fixture();
  const world = movableClock(start, "Europe/Berlin");
  const turns: Turn[] = [];
  const arrivals = new Set<() => void>();
  const secrets = new Map<string, SecretStore>();
  const startApp = () =>
    startHost({
      database: project.database,
      assets: repoPath("dist"),
      clock: world.clock,
      forges,
      mcpSecrets(key) {
        const store = secrets.get(key) ?? memorySecrets();
        secrets.set(key, store);
        return store;
      },
      async run(input, emit) {
        const answered = Promise.withResolvers<string>();
        turns.push({
          input,
          answer: (text = "Answer to: " + asked(input)) => answered.resolve(text),
          fail: (reason) => answered.reject(Error(reason)),
        });
        for (const arrive of arrivals) arrive();
        arrivals.clear();
        emit({ type: "session", value: input.sessionId ?? "session-" + turns.length });
        emit({ type: "status", value: "running" });
        input.signal.addEventListener("abort", () => answered.reject(Error("Stopped")), { once: true });
        emit({ type: "text", value: await answered.promise, startsMessage: true });
      },
    });
  let host = startApp();
  const browser = await chromium.launch();
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    timezoneId: "Europe/Berlin",
    colorScheme: "dark",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  const errors: string[] = [];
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

  const bar = page.locator(".threadbar");
  const chat = page.locator(".agent-chat");
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (label: string) => settings.getByRole("button", { name: label, exact: true });
  const option = (label: string) => page.getByRole("option", { name: label, exact: true });
  const task = (title: string) => settings.locator(".pref-row").filter({ hasText: title });
  async function tasksPage() {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await button("Scheduled tasks").click();
    await button("New task").waitFor();
  }
  return {
    tasksPage,
    async taskAction(name: string, action: string) {
      await button("Actions for " + name).click();
      await page.getByRole("menuitem", { name: action, exact: true }).click();
    },
    /** Switches to the light theme, from the page of tasks and back to it. */
    async light() {
      await button("Appearance").click();
      await button("Light").click();
      await page.locator('.workbench[data-theme="light"]').waitFor();
      await tasksPage();
    },
    /** The host that started first. */
    ...{ host, page, project, turns, errors, bar, chat, settings, button, option, task },
    /** Closes W Code and opens it again, `meanwhile` with nothing running. */
    async restart(meanwhile?: () => void) {
      await page.goto("about:blank");
      await host.close();
      meanwhile?.();
      host = startApp();
      await page.goto(host.url);
    },
    /** Resolves with the turn number `index` once the host has started it. */
    async turn(index: number) {
      while (turns.length <= index) await new Promise<void>((resolve) => arrivals.add(resolve));
      return turns[index];
    },
    /** Moves the clocks of the host and the page to this many minutes after nine. */
    async advance(minutes: number) {
      await page.clock.setFixedTime(start + minutes * 60000);
      world.advance(start + minutes * 60000);
    },
    row: (title: string) => bar.locator("[data-thread]").filter({ hasText: title }),
    status: (title: string, text: string) =>
      task(title).locator(".st-status").filter({ hasText: text }).waitFor(),
    async shot(label: string) {
      await page.mouse.move(2, 2);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(shots, label + ".png"), animations: "disabled" });
    },
    async closeSettings() {
      await button("Close").click();
      await settings.waitFor({ state: "detached" });
    },
    /** The dialog with this name, and what picks an option in one of its lists. */
    dialog(name: string) {
      const dialog = page.getByRole("dialog", { name, exact: true });
      const choose = async (label: string, value: string) => {
        await dialog.getByLabel(label, { exact: true }).click();
        await option(value).click();
      };
      return { dialog, choose };
    },
    async close() {
      await browser.close();
      await host.close();
      await rm(project.profile, { recursive: true, force: true }).catch(() => {});
    },
  };
}
export async function automation(
  name: string,
  passed: string,
  script: (app: Awaited<ReturnType<typeof open>>) => Promise<void>,
  forges?: ForgeOptions,
) {
  const app = await open(name, forges);
  try {
    await script(app);
    assert.deepEqual(app.errors, []);
    console.log(passed);
  } finally {
    await app.close();
  }
}
