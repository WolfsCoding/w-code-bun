// Run after build:web. The command palette finds threads by title, branch, pull request, project and
// message text, and projects, settings and themes. The sidebar search shows the message it found.
// No provider is contacted. Screenshots go to the folder given, or artifacts/palette.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import type { Message, Thread } from "@w-code/contracts";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/palette");
await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const root = await realpath(project.root);
const profile = await realpath(project.profile);
const comet = join(profile, "comet");
await mkdir(comet);

const db = new Database(project.database);
const saved: { threads: Thread[] } = JSON.parse(
  db.query<{ data: string }, [string]>("SELECT data FROM projects WHERE root=?").get(root)!.data,
);
const [, long, inWorktree, withPull, settled] = saved.threads;
long.messages = Array.from({ length: 400 }, (_, index): Message =>
  index % 2
    ? { role: "assistant", text: `Part ${index} is done.\n\n- It has **tests**.`, createdAt: Date.now() }
    : { role: "user", text: `What about part ${index}?`, createdAt: Date.now() },
);
long.messages[151].text +=
  "\n\nThe telescope sees more now. The **quasar** drifts past `src/search.ts` and stays in view.";
long.messages[391].text += "\n\nOther quasars are not part of it.";
inWorktree.title = "Show what happened";
inWorktree.worktree = join(profile, "Activity feed");
withPull.pullRequests = [
  {
    repository: "orbit/orbit",
    number: 482,
    title: "Soften the contrast",
    url: "https://github.com/orbit/orbit/pull/482",
    state: "open",
    draft: false,
    head: "night/contrast",
  },
];
settled.settled = true;
db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(saved), root]);
db.close();

const host = startHost({ database: project.database, assets: repoPath("dist") });
const added = await fetch(host.origin + "/api/addProject", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify([comet]),
});
assert(added.ok, await added.text());
const browser = await chromium.launch();
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    locale: "en-US",
    reducedMotion: "reduce",
  });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  const shot = (name: string) => page.screenshot({ path: join(shots, name + ".png") });
  const input = page.getByRole("combobox", { name: "Type a command" });
  const options = page.getByRole("option");
  const headings = page.locator(".wc-heading");
  const selected = page.getByRole("option", { selected: true });
  async function search(text: string) {
    if (!(await input.count())) await page.keyboard.press("Control+Shift+p");
    await input.fill(text);
  }
  const row = (title: string, detail: string) =>
    options.filter({ hasText: title }).filter({ hasText: detail });
  const openThread = page.locator('.tb-open[aria-current="page"]');
  const showsThread = (title: string) =>
    openThread.and(page.getByLabel(title, { exact: true })).waitFor();

  await search("");
  assert.deepEqual(await headings.allInnerTexts(), ["Commands", "Recent threads"]);
  assert.match(await selected.innerText(), /New thread/);
  await page.keyboard.press("End");
  assert.match(await selected.innerText(), /Show what happened|Refine dark mode|Add keyboard shortcuts/);
  await shot("recent");
  // The settled thread is only there for a search.
  assert.equal(await options.filter({ hasText: "Organize project tags" }).count(), 0);
  await search("organize tags");
  await row("Organize project tags", "orbit").waitFor();

  // By what an agent wrote, in a message that is not rendered yet.
  await search("quasar drifts");
  const hit = row("Add keyboard shortcuts", "The quasar drifts past src/search.ts");
  await hit.waitFor();
  assert.deepEqual(await headings.allInnerTexts(), ["In messages"]);
  assert.match(await hit.locator(".clip > small").innerText(), /^Agent: …/);
  assert.deepEqual(await hit.locator("mark").allInnerTexts(), ["quasar", "drifts"]);
  await shot("message");
  await page.keyboard.press("Enter");
  await showsThread("Add keyboard shortcuts");
  const bar = page.getByRole("search", { name: "Find in thread" });
  await bar.locator("small").getByText("1/1", { exact: true }).waitFor();
  assert.equal(await bar.getByRole("textbox").inputValue(), "quasar drifts");
  const activeMatch = () =>
    page.evaluate(() => {
      const [match] = CSS.highlights.get("chat-find-active")!;
      const range = document.createRange();
      range.setStart(match.startContainer, match.startOffset);
      range.setEnd(match.endContainer, match.endOffset);
      const box = range.getBoundingClientRect();
      const view = document.querySelector(".chat-log")!.getBoundingClientRect();
      return {
        text: range.toString(),
        message: match.startContainer
          .parentElement!.closest("[data-message]")!
          .getAttribute("data-message"),
        seen: box.height > 0 && box.top >= view.top && box.bottom <= view.bottom,
      };
    });
  assert.deepEqual(await activeMatch(), { text: "quasar drifts", message: "151", seen: true });
  await shot("jump");
  // Again from the open thread, now with matches in two messages. The whole word is the better one.
  await search("quasar");
  await hit.click();
  await bar.locator("small").getByText("1/2", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await bar.waitFor({ state: "detached" });

  // By branch and by pull request.
  await search("activity-feed");
  await row("Show what happened", "Branch: feature/activity-feed").waitFor();
  await shot("branch");
  await page.keyboard.press("Enter");
  await showsThread("Show what happened");
  await search("482");
  await row("Refine dark mode", "Pull request: #482 Soften the contrast").waitFor();
  await search("night/contrast");
  await row("Refine dark mode", "Branch: night/contrast").waitFor();
  await page.keyboard.press("Enter");
  await showsThread("Refine dark mode");

  // The sidebar search shows the text around a match in a message, and opens the thread there.
  const filter = page.getByRole("searchbox", { name: "Filter projects and threads" });
  const threads = page.locator(".tb-open");
  await filter.fill("quasar");
  const excerpt = threads.and(page.getByLabel("Add keyboard shortcuts")).locator(".tb-excerpt");
  await excerpt.waitFor();
  assert.equal(await threads.count(), 1);
  assert.match(await excerpt.innerText(), /^Agent: … ?.*The quasar drifts past src\/search\.ts and/);
  assert.deepEqual(await excerpt.locator("mark").allInnerTexts(), ["quasar"]);
  await shot("sidebar-dark");
  await excerpt.click();
  await bar.locator("small").getByText("1/2", { exact: true }).waitFor();
  assert.deepEqual(await activeMatch(), { text: "quasar", message: "151", seen: true });
  await shot("sidebar-jump");
  // A title says enough on its own.
  await filter.fill("keyboard");
  await threads.and(page.getByLabel("Add keyboard shortcuts")).waitFor();
  assert.equal(await excerpt.count(), 0);
  await filter.fill("quasar nowhere");
  await page.getByText("No matching threads").waitFor();
  await filter.fill("");

  // Settings open at the row.
  await search("motion");
  await shot("settings");
  await row("Reduce motion", "Appearance").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.id), "pref-reducedMotion");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // Commands only.
  await search(">project");
  assert.deepEqual(await headings.allInnerTexts(), ["Commands"]);
  await search("Manage Worktrees");
  assert.match(await selected.innerText(), /^Manage Worktrees/);
  // One word in every group.
  await search("search");
  await headings.getByText("In messages").waitFor();
  await shot("mixed-dark");
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("mixed-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await search("no such thing");
  await page.getByText("No results found").waitFor();

  // Themes and the color scheme.
  await search("color scheme light");
  await page.keyboard.press("Enter");
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await filter.fill("quasar");
  await excerpt.waitFor();
  await shot("sidebar-light");
  await page.setViewportSize({ width: 420, height: 800 });
  await shot("sidebar-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await filter.fill("");
  await search("search");
  await headings.getByText("In messages").waitFor();
  await shot("mixed-light");
  await search("dark theme");
  await headings.getByText("Themes").waitFor();
  await shot("themes");

  await search("comet");
  await row("comet", comet).click();
  await page.locator(".wc-project").getByText("comet").waitFor();

  assert.deepEqual(errors, []);
  console.log(
    "The palette finds threads, messages, projects, settings and themes. Screenshots in " + shots,
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
