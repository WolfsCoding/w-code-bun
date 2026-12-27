// Run after build:web. The rows of the sidebar show the branch, terminals, subagents, pull requests
// and issues of their threads, open the links and show a card under the pointer. Then the settings
// move the items. Screenshots go to the folder given, or artifacts/thread-rows.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import type { Thread } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { startHost } from "@w-code/server";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/thread-rows");
await mkdir(shots, { recursive: true });
const { git, ...project } = await worktreeFixture();
const url = "https://github.com/example/orbit/";
const pull = (number: number, title: string, state: PullLink["state"]) => ({
  repository: "example/orbit",
  number,
  title,
  url: url + "pull/" + number,
  state,
  draft: false,
});
const issue = { repository: "example/orbit", number: 17, title: "Keep focus", url: url + "issues/17" };
const extra: Record<string, Partial<Thread>> = {
  "Add keyboard shortcuts": {
    pullRequests: [pull(42, "Improve keyboard navigation", "merged"), pull(43, "Tidy up", "open")],
    issues: [issue],
  },
  "Build the activity feed": {
    worktree: join(project.profile, "Activity feed"),
    pullRequests: [pull(44, "Show the feed", "open")],
  },
  "Refine dark mode": { pullRequests: [pull(45, "Darker panels", "closed")] },
};
{
  using db = new Database(project.database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads) Object.assign(thread, extra[thread.title]);
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}
const finish = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  terminal: true,
  run: async (_, emit) => {
    emit({ type: "status", value: "running" });
    const subagent = { title: "Find search calls", kind: "Explore", started: Date.now(), steps: [] };
    const step = { id: "agent", name: "Agent", detail: "Find search calls" };
    emit({ type: "tool", value: { ...step, status: "running", subagent } });
    await finish.promise;
    emit({ type: "tool", value: { ...step, status: "completed", subagent } });
    emit({ type: "text", value: "Found two calls." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  // The pages behind the links must not reach GitHub.
  const asked: string[] = [];
  await page.route(/\/api\/(pull|issue)/, (route) => {
    asked.push(new URL(route.request().url()).pathname);
    return route.fulfill({ status: 400, json: { error: "Offline" } });
  });
  await page.goto(host.url);
  const bar = page.locator(".threadbar");
  const row = (title: string) =>
    bar.locator(".tb-row", { has: page.getByRole("button", { name: title, exact: true }) });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const search = "Improve project search";
  const keys = "Add keyboard shortcuts";
  const feed = "Build the activity feed";

  const badge = row(keys).locator(".tb-pr");
  await badge.waitFor();
  assert.equal(await badge.textContent(), "#42+1");
  assert.equal(await badge.getAttribute("data-tip"), "#42 Improve keyboard navigation · Merged");
  assert.equal(await row(keys).locator(".pr-merged .lunicon-branch-merge").count(), 1);
  assert.equal(await row("Refine dark mode").locator(".tb-pr.pr-bad").count(), 1);
  assert.equal(await row(keys).locator(".tb-badge").last().textContent(), "#17");

  // A terminal and a subagent count while they run.
  await page
    .getByRole("navigation", { name: "Thread Tools" })
    .getByRole("button", { name: "Thread Terminal", exact: true })
    .click();
  await row(search).locator('[data-tip="1 open terminal"]').waitFor();
  await page.getByLabel("Message agent").fill("Where is search called?");
  await page.getByLabel("Send message", { exact: true }).click();
  await row(search).locator('[data-tip="1 subagent running"]').waitFor();
  assert.equal(await row(keys).locator(".tb-count").count(), 0);

  // The card names the branch of the thread's own worktree.
  await row(feed).locator(".tb-title").hover();
  const card = page.getByRole("tooltip");
  await card.getByText("feature/activity-feed", { exact: true }).waitFor();
  await card.getByText("#44 Show the feed · Open").waitFor();
  const [cardBox, rowBox] = [(await card.boundingBox())!, (await row(feed).boundingBox())!];
  assert(cardBox.x >= rowBox.x + rowBox.width - 12, "The card covers the row");
  await shot("card");
  finish.resolve();
  await row(search).locator('[data-tip="1 subagent running"]').waitFor({ state: "detached" });

  // A badge opens what it names, in its own thread.
  await badge.click();
  await page.locator(".threadbar .current .tb-title", { hasText: keys }).waitFor();
  assert(asked.some((path) => path.startsWith("/api/pull")));
  await row(keys).locator(".tb-badge").last().click();
  while (!asked.some((path) => path.startsWith("/api/issue"))) await page.waitForRequest(/\/api\/issue/);
  await row(feed).click();

  // Move the branch from Hidden to the bottom line with the keyboard, and the time by dragging.
  await page.keyboard.press("Control+,");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("button", { name: "Customize", exact: true }).click();
  const line = (name: string) => dialog.getByRole("group", { name, exact: true });
  const items = (name: string) =>
    line(name)
      .locator("[data-item]")
      .evaluateAll((all) => all.map((item) => (item as HTMLElement).dataset.item));
  const item = (name: string) => dialog.getByRole("button", { name: "Move " + name, exact: true });
  await item("Branch").focus();
  await page.keyboard.press("ArrowUp");
  assert.equal((await items("Bottom"))[0], "branch");
  assert(await item("Branch").evaluate((node) => node === document.activeElement));
  await page.keyboard.press("ArrowRight");
  assert.deepEqual((await items("Bottom")).slice(0, 3), ["environment", "branch", "spacer"]);
  await item("Thread title").focus();
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("ArrowDown");
  assert((await items("Bottom")).includes("title"), "The title can be hidden");
  await page.keyboard.press("ArrowUp");
  assert.deepEqual(await items("Middle"), ["title"]);
  await item("Time and status").dragTo(line("Middle"), { targetPosition: { x: 500, y: 20 } });
  assert.deepEqual(await items("Middle"), ["title", "time"]);
  await item("Environment").dragTo(line("Hidden"));
  assert.deepEqual(await items("Hidden"), ["environment"]);
  await line("Hidden").scrollIntoViewIfNeeded();
  await shot("settings");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await row(feed).locator(".tb-branch", { hasText: "feature/activity-feed" }).waitFor();
  await row(search).locator(".tb-branch", { hasText: "main" }).waitFor();
  assert.equal(await row(feed).locator(".tb-titled .tb-time").count(), 1);
  await page.mouse.move(800, 400);
  await shot("branches");

  // A branch switched outside the app shows once the window has the focus again.
  git("switch", "-c", "try/outside");
  await page.evaluate(() => window.dispatchEvent(new Event("focus")));
  await row(search).locator(".tb-branch", { hasText: "try/outside" }).waitFor();

  await page.reload();
  await row(feed).locator(".tb-branch", { hasText: "feature/activity-feed" }).waitFor();
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("button", { name: "Light", exact: true }).click();
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("button", { name: "Customize", exact: true }).click();
  await line("Hidden").scrollIntoViewIfNeeded();
  await shot("settings-light");
  await dialog.getByRole("button", { name: "Reset to default", exact: true }).click();
  assert.deepEqual(await items("Hidden"), ["branch"]);
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await row(feed).locator(".tb-title").hover();
  await card.getByText("feature/activity-feed", { exact: true }).waitFor();
  await shot("card-light");
  await page.setViewportSize({ width: 830, height: 660 });
  await page.keyboard.press("Control+,");
  await dialog.getByRole("button", { name: "Appearance", exact: true }).click();
  await dialog.getByRole("button", { name: "Customize", exact: true }).click();
  await line("Hidden").scrollIntoViewIfNeeded();
  await shot("settings-narrow");
  await dialog.getByRole("button", { name: "Done", exact: true }).click();
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  assert(await bar.evaluate((node) => node.scrollWidth === node.clientWidth));
  await shot("narrow");
  assert.deepEqual(errors, []);
  console.log("Thread rows passed. Screenshots in " + shots);
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
