// Run after build:web. Snoozes the fixture's threads to a chosen time, for a duration and until
// woken. Screenshots go to the folder given, or artifacts/snooze.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/snooze");
await mkdir(shots, { recursive: true });
const project = await fixture();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Done." }),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const start = new Date(2026, 9, 6, 10, 15);
  await page.clock.install({ time: start });
  await page.goto(host.url);
  const bar = page.getByRole("complementary", { name: "Threads" });
  const row = (title: string) => bar.locator(".tb-row", { hasText: title });
  const time = (title: string) => row(title).locator(".tb-time");
  const dialog = page.getByRole("dialog", { name: "Custom snooze" });
  const submit = dialog.getByRole("button", { name: "Snooze", exact: true });
  const [shortcuts, feed, dark, tags] = [
    "Add keyboard shortcuts",
    "Build the activity feed",
    "Refine dark mode",
    "Organize project tags",
  ];
  const pick = async (title: string, option: string) => {
    await row(title).hover();
    await row(title).getByLabel("Snooze Thread").click();
    await page.getByRole("menuitem", { name: option }).click();
  };

  await row(shortcuts).hover();
  await row(shortcuts).getByLabel("Snooze Thread").click();
  await page.screenshot({ path: join(shots, "1-menu.png") });
  await page.getByRole("menuitem", { name: "Custom…" }).click();
  assert.equal(await dialog.getByLabel("Date").inputValue(), "2026-10-06");
  assert.equal(await dialog.getByLabel("Time").inputValue(), "11:15");
  await dialog.getByLabel("Time").fill("09:00");
  await submit.click();
  await dialog.getByText("Choose a valid date and time in the future.").waitFor();
  await page.screenshot({ path: join(shots, "2-error.png") });
  await dialog.getByLabel("Date").fill("2026-11-20");
  assert.equal(await dialog.getByRole("alert").count(), 0);
  await submit.click();
  await bar.locator(".tb-toggle", { hasText: "Snoozed" }).click();
  assert.match(await time(shortcuts).innerText(), /20/);

  await pick(feed, "Custom…");
  await dialog.getByRole("button", { name: "Duration" }).click();
  await dialog.getByLabel("Snooze for").fill("0");
  await submit.click();
  await dialog.getByText("Enter a positive duration.").waitFor();
  await dialog.getByLabel("Snooze for").fill("90");
  await dialog.getByRole("combobox", { name: "Unit" }).click();
  await page.getByRole("option", { name: "Minutes" }).click();
  await page.screenshot({ path: join(shots, "3-duration.png") });
  await dialog.getByLabel("Snooze for").press("Enter");
  assert.match(await time(feed).innerText(), /11:45/);

  await pick(dark, "Indefinitely");
  assert.equal(await time(dark).innerText(), "Until woken");
  await page.screenshot({ path: join(shots, "4-snoozed.png") });

  await pick(tags, "Custom…");
  await dialog.getByRole("button", { name: "Edit snooze options" }).click();
  await page.getByRole("dialog", { name: "Settings" }).getByText("Snooze options").waitFor();
  await page.keyboard.press("Escape");

  // Time wakes the one with a duration only.
  await page.clock.fastForward("02:00:00");
  await row(feed).getByText("Woke").waitFor();
  await page.clock.fastForward(50 * 24 * 3600000);
  await row(shortcuts).getByText("Woke").waitFor();
  assert.equal(await time(dark).innerText(), "Until woken");
  await row(dark).locator(".tb-open").click();
  await page.getByRole("textbox", { name: "Message agent" }).fill("Go on");
  const saved = page.waitForResponse(
    (r) =>
      r.url().endsWith("/api/persist") &&
      r
        .request()
        .postDataJSON()[0]
        .threads.some(
          (t: { title: string; snoozedUntil?: number; messages: { text: string }[] }) =>
            t.title === dark && !t.snoozedUntil && t.messages.at(-1)?.text === "Done.",
        ),
  );
  await page.keyboard.press("Enter");
  await bar.locator(".tb-toggle", { hasText: "Snoozed" }).waitFor({ state: "detached" });
  await page.clock.runFor(1000);
  await saved;
  assert.deepEqual(errors, []);
  console.log("Snoozing works. Screenshots: " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
