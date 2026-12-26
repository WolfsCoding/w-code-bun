// Run after build:web. A thread says when its folder is gone, and goes on once the project knows
// its new folder, in the project folder when its worktree is gone, or without a project.
// Screenshots go to the folder given, or artifacts/moved-folder.
import assert from "node:assert/strict";
import { mkdir, realpath, rename, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/moved-folder");
await mkdir(shots, { recursive: true });
const { git, ...project } = await worktreeFixture();
const orbit = await realpath(project.root);
const profile = await realpath(project.profile);
const moved = join(profile, "work", "orbit");
await mkdir(join(profile, "work"));
const runs: RunInput[] = [];
const open = () =>
  startHost({
    database: project.database,
    assets: repoPath("dist"),
    run: async (input, emit) => {
      runs.push(input);
      emit({ type: "session", value: "session-" + runs.length });
      emit({ type: "text", value: "Answer " + runs.length + "." });
    },
  });
let host = open();
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const notice = chat.getByRole("status").filter({ hasText: "Workspace folder missing" });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const focus = () => page.evaluate(() => window.dispatchEvent(new Event("focus")));
  const ask = async (text: string) => {
    await composer.fill(text);
    await composer.press("Enter");
    await chat.getByText(`Answer ${runs.length + 1}.`).waitFor();
    return runs.at(-1)!;
  };
  assert.equal((await ask("Trim the query")).cwd, orbit);
  assert.equal((await ask("And the tags")).sessionId, "session-1");

  // Git can be at work in a folder that is open, so it is moved while the app is closed.
  const restart = async (from: string, to: string) => {
    await page.goto("about:blank");
    await host.close();
    await rename(from, to);
    host = open();
    await page.goto(host.url);
  };
  await restart(orbit, moved);
  await notice.getByText(orbit, { exact: true }).waitFor();
  await rename(moved, orbit);
  await focus();
  await notice.waitFor({ state: "detached" });
  await restart(orbit, moved);
  await notice.getByText(orbit, { exact: true }).waitFor();
  await shot("missing");
  await composer.fill("Go on");
  await composer.press("Enter");
  await page.getByText("The folder of this thread is missing.", { exact: false }).waitFor();
  assert.equal(await composer.innerText(), "Go on");
  assert.equal(runs.length, 2);
  await notice.getByRole("button", { name: "Check again" }).click();
  await notice.getByRole("button", { name: "Check again" }).waitFor();

  // Without the desktop app the path is typed.
  await notice.getByRole("button", { name: "Change project folder" }).click();
  const path = page.getByRole("dialog", { name: "Change project folder" }).locator("input");
  assert.equal(await path.inputValue(), orbit);
  await shot("path");
  await path.fill(join(profile, "nowhere"));
  await path.press("Enter");
  await page.getByText("Folder not found", { exact: false }).waitFor();
  await notice.getByRole("button", { name: "Change project folder" }).click();
  await path.fill(moved);
  await path.press("Enter");
  await notice.waitFor({ state: "detached" });
  const next = await ask("Go on");
  assert.equal(next.cwd, moved);
  // The provider's session belongs to the old folder. The conversation goes along as text.
  assert.equal(next.sessionId, undefined);
  assert(next.prompt.includes("Trim the query"));
  assert.equal((await ask("Once more")).sessionId, "session-3");
  await page.reload();
  assert.equal((await ask("After a reload")).cwd, moved);

  // Settings name the folder too.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.locator(".pj-pick", { hasText: "orbit" }).getByRole("button").first().click();
  await settings.getByLabel(`Grouping rule for ${moved} on Local`, { exact: true }).waitFor();
  await shot("settings");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await settings.getByRole("button", { name: "Close", exact: true }).click();

  // Moved again. Without a project the thread goes on.
  await restart(moved, orbit);
  await notice.getByText(moved, { exact: true }).waitFor();
  await shot("missing-light");
  await page.setViewportSize({ width: 830, height: 660 });
  await shot("missing-narrow");
  await notice.getByRole("button", { name: "Continue without project" }).click();
  await page
    .getByRole("alertdialog", { name: "Continue without project?" })
    .getByRole("button", { name: "Continue" })
    .click();
  await notice.waitFor({ state: "detached" });
  const free = await ask("Without a project");
  assert(free.cwd.startsWith(join(profile, "scratch")), free.cwd);
  assert(free.prompt.includes("Trim the query"));
  assert.deepEqual(errors, []);
  console.log("Moved folder passed. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
