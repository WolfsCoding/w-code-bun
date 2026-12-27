import { strict as assert } from "node:assert";
import { Database } from "bun:sqlite";
import { join } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import type { Browser, Locator, Page } from "playwright";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import type { State } from "@w-code/contracts";
import { choose, tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const pages = [
  "General",
  "Appearance",
  "Chat",
  "Diffs & pull requests",
  "Keybindings",
  "SnapShots",
  "Providers",
  "Tools",
  "Threads",
  "Browser",
  "Devices",
  "Scheduled tasks",
  "Workflows",
  "Projects",
  "Source control & issues",
  "Worktrees",
  "Environments",
  "Sharing & access",
  "Maintenance",
  "Labs",
  "About",
  "Archive",
];
const day = 86_400_000;
const [kept, quiet, archived] = [
  "Add keyboard shortcuts",
  "Build the activity feed",
  "Refine dark mode",
];

async function projectWithHistory() {
  const project = await worktreeFixture();
  const { root, git, profile, database } = project;
  const origin = join(profile, "origin.git");
  git("clone", "--bare", "--quiet", root, origin);
  git("remote", "add", "origin", origin);
  git("fetch", "--quiet", "origin");
  git("branch", "--set-upstream-to", "origin/main", "main");
  // Only the remote has this commit until the app fetches.
  const ahead = git("commit-tree", "HEAD^{tree}", "-p", "HEAD", "-m", "Remote only");
  git("update-ref", "refs/heads/remote-only", ahead);
  git("-C", origin, "fetch", "--quiet", root, "+remote-only:main");
  await Bun.write(
    join(root, "src/project.ts"),
    "  export interface Project { name: string; tags: string[] }  \n",
  );
  const search = join(root, "src/search.ts");
  await Bun.write(search, (await Bun.file(search).text()).replace("limit = 10", "limit = 20"));
  using db = new Database(database);
  const row = db.query<{ root: string; data: string }, []>("SELECT root,data FROM projects").get()!;
  const state: State = JSON.parse(row.data);
  for (const t of state.threads) {
    if (t.title === quiet) {
      t.updated = Date.now() - 30 * day;
      t.messages = [{ role: "user", text: "Add a feed" }];
    }
    if (t.title === archived) Object.assign(t, { settled: true, archivedAt: Date.now() - day });
  }
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
  return { ...project, ahead };
}

/** Changes a setting on every page, sees what it does, reloads and finds it still set. */
export async function everyPage(browser: Browser, shots?: string) {
  const project = await projectWithHistory();
  let finish = () => {};
  await withCleanup(async (defer) => {
    defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
    const host = startHost({
      ...project,
      assets: repoPath("dist"),
      terminal: true,
      run: async (_, emit) => {
        emit({
          type: "tool",
          value: { id: "test", name: "Command", detail: "bun test", status: "completed" },
        });
        emit({ type: "text", value: "Search now trims.\n\nTags are" });
        await new Promise<void>((done) => (finish = done));
        emit({ type: "text", value: " included." });
      },
    });
    defer(() => host.close());
    const context = await browser.newContext({
      viewport: { width: 1550, height: 824 },
      colorScheme: "dark",
      locale: "en-US",
    });
    defer(() => context.close());
    const page = await context.newPage();
    const errors: string[] = [];
    page.on("pageerror", (error) => errors.push(error.message));
    page.setDefaultTimeout(6000);
    // The signed-in GitHub account belongs to whoever runs this.
    await page.route("**/api/sourceControl", async (route) => {
      const real = (await (await route.fetch()).json()) as { git: string };
      assert.match(real.git, /^\d+\.\d+/);
      await route.fulfill({ json: { ...real, gh: "2.0.0", account: "example" } });
    });
    await page.goto(host.url);
    const dialog = page.getByRole("dialog", { name: "Settings" });
    const button = (name: string) => dialog.getByRole("button", { name, exact: true });
    const label = (name: string) => dialog.getByLabel(name, { exact: true });
    const title = (name: string) => tip(page, name);
    const usage = page
      .getByRole("navigation", { name: "Pages" })
      .getByRole("button", { name: "Usage", exact: true });
    const pick = (name: string, value: string) => choose(label(name), value);
    const valueOf = (field: Locator) => field.evaluate((el) => (el as HTMLInputElement).value);
    const thread = (name: string) =>
      page.locator(".threadbar").getByRole("button", { name, exact: true });
    const style = (selector: string, property: string) =>
      page
        .locator(selector)
        .first()
        .evaluate((el, name) => getComputedStyle(el).getPropertyValue(name), property);
    async function settings(name: string, advanced = false) {
      if (!(await dialog.isVisible())) await page.keyboard.press("Control+,");
      await button(name).click();
      if (advanced) await button("Advanced").click();
    }
    const close = async () => {
      await button("Close").click();
      await dialog.waitFor({ state: "detached" });
    };
    const isOn = async (name: string) => (await label(name).getAttribute("aria-checked")) === "true";
    const flip = async (name: string) => {
      const before = await isOn(name);
      await label(name).click();
      assert.equal(await isOn(name), !before, name);
    };
    await thread(kept).waitFor();

    if (shots) {
      await mkdir(shots, { recursive: true });
      await page.setViewportSize({ width: 1280, height: 1000 });
      for (const [i, name] of pages.entries()) {
        await settings(name);
        for (const more of await dialog.getByRole("button", { name: "Advanced" }).all())
          await more.click();
        if (name === "Source control & issues") await dialog.locator("#pref-github").getByText("Authenticated as").waitFor();
        await page.evaluate(() => document.fonts.ready);
        // Grow until the whole page is on screen.
        const height = await dialog
          .locator(".pref-scroll")
          .evaluate((el) => Math.max(900, el.scrollHeight + 50));
        await page.setViewportSize({ width: 1280, height: height + 80 });
        await dialog.evaluate((el, height) => {
          el.style.height = el.style.maxHeight = height + "px";
        }, height);
        const file = String(i + 1).padStart(2, "0") + "-" + name.toLowerCase().replace(/\W+/g, "-");
        await dialog.screenshot({ path: join(shots, file + ".png"), animations: "disabled" });
        await dialog.evaluate((el) => el.removeAttribute("style"));
        await page.setViewportSize({ width: 1280, height: 1000 });
      }
      await close();
      await page.setViewportSize({ width: 1550, height: 824 });
    }

    // Titles are hidden where T3 Code hides them, but still name their section.
    await settings("Archive");
    const heading = dialog.getByRole("heading", { name: "Archived threads", exact: true });
    assert((await heading.boundingBox())!.width <= 1);
    const groups = await dialog
      .getByRole("navigation", { name: "Settings sections" })
      .locator("[data-section]")
      .allInnerTexts();
    assert.deepEqual(
      groups.map((text) => text.trim()),
      pages,
    );

    await settings("General");
    await pick("Time format", "24-hour");
    await flip("Terminal close confirmation");
    assert.equal(await usage.count(), 1);
    await button("Navigation entries").click();
    await label("Usage").uncheck();
    await close();
    assert.equal(await usage.count(), 0);

    await settings("Appearance");
    const plain = await style("footer", "color");
    await label("Contrast").press("Home");
    assert.notEqual(await style("footer", "color"), plain);
    const font = dialog.getByRole("combobox", { name: "Interface font", exact: true });
    await font.fill("No Such Font 12");
    await font.press("Enter");
    await dialog.getByText("This font is not installed.").waitFor();
    await font.fill("Arial");
    await font.press("Enter");
    assert.match(await style(".workbench", "font-family"), /^"?Arial/);
    await pick("Chat width", "full");
    await pick("Effort display", "bars");
    await button("Advanced").last().click();
    await flip("Separate fonts");
    await pick("Terminal font size", "18");

    await settings("Chat");
    await pick("Tool calls in chat", "hideAll");
    await flip("Screen reader window title");
    await settings("Threads", true);
    await pick("Reasoning effort", "high");
    await pick("Response streaming", "paragraph");
    const options = dialog.getByRole("group", { name: /^Snooze option/ });
    const count = await options.count();
    await button("Add option").click();
    assert.equal(await options.count(), count + 1);
    const last = options.nth(count);
    await choose(last.getByLabel("When"), "after");
    await choose(last.getByLabel("Unit"), "minutes");
    await last.getByLabel("Amount").fill("37");
    await last.getByLabel("Amount").press("Enter");
    await flip("Auto-settle inactive threads");
    assert.equal(await label("Days of inactivity before auto-settle").count(), 0);
    await flip("Auto-settle inactive threads");
    await label("Days of inactivity before auto-settle").fill("14");
    await label("Days of inactivity before auto-settle").press("Enter");
    await close();

    // The quiet thread went to Settled. Its row offers to bring it back.
    assert.equal(await thread(quiet).count(), 0);
    await page.locator(".tb-toggle", { hasText: "Settled" }).click();
    const row = (name: string) =>
      page.locator(".tb-row", { has: page.getByRole("button", { name, exact: true }) });
    await row(quiet).hover();
    await tip(row(quiet), "Un-settle Thread").waitFor();
    await row(kept).hover();
    await tip(row(kept), "Snooze Thread").click();
    await page.getByText("In 37 minutes").waitFor();
    await page.keyboard.press("Escape");

    // A new thread has no open files, so its chat fills the window.
    await thread(kept).click();
    await title("New Thread").click();
    await page.getByRole("img", { name: "High effort" }).waitFor();
    assert.equal(await page.title(), "New thread - W Code Bun");
    assert((await page.locator(".agent-chat .composer").boundingBox())!.width > 900);
    await page.getByLabel("Message agent").fill("Trim the query");
    await page.keyboard.press("Enter");
    const log = page.getByRole("log", { name: "Conversation" });
    await log.getByText("Search now trims.").waitFor();
    assert.equal(await log.getByText("Tags are").count(), 0);
    assert.equal(await log.getByText("bun test").count(), 0);
    assert.equal(await page.title(), "Working - Trim the query - W Code Bun");
    finish();
    await log.getByText("Tags are included.").waitFor();
    await page.locator(".chat-announcer").getByText("Agent finished.").waitFor();
    await page.waitForFunction(() => document.title === "Trim the query - W Code Bun");
    assert.match(await log.locator("time").first().innerText(), /^([01]\d|2[0-3]):[0-5]\d$/);

    await page.keyboard.press("Control+j");
    await page.locator(".xterm-rows").waitFor();
    assert.equal(await style(".xterm-rows", "font-size"), "18px");
    await title("Close Local").click();
    await page.locator(".xterm-rows").waitFor({ state: "detached" });

    await settings("Diffs & pull requests");
    assert.equal(await valueOf(label("Diff layout")), "stacked");
    assert.equal(await valueOf(label("Default diff file state")), "collapsed");
    await pick("Diff layout", "split");
    await pick("Default diff file state", "expanded");
    await pick("Default diff file state", "collapsed");
    await close();
    await title("Source Control").click();
    await title("Git Actions").click();
    await page.getByText("Review Unstaged Changes", { exact: true }).click();
    const files = page.locator(".patch-file-title button[aria-expanded]");
    await files.nth(1).waitFor();
    assert.deepEqual(
      await files.evaluateAll((list) => list.map((el) => el.getAttribute("aria-expanded"))),
      ["false", "false"],
    );
    await page.locator(".patch-file-title button", { hasText: "search.ts" }).click();
    await page.locator(".patch-code.split").waitFor();
    await page.getByRole("button", { name: "Show Changes src/project.ts", exact: true }).click();
    const hint = page.getByText("Show Whitespace Differences", { exact: true });
    await hint.waitFor();
    await settings("Diffs & pull requests");
    await flip("Hide whitespace changes by default");
    await close();
    await hint.waitFor({ state: "detached" });
    await title("Stacked diff view").click();
    await settings("Diffs & pull requests");
    assert.equal(await valueOf(label("Diff layout")), "stacked");

    await settings("Maintenance");
    const behind = page.getByLabel("1 behind", { exact: true }).first();
    await choose(label("Background activity"), "advanced");
    await label("Git fetch interval in seconds").fill("1");
    await label("Git fetch interval in seconds").press("Enter");
    await button("Done").click();
    await behind.waitFor();

    await settings("Providers");
    await label("Health check interval").fill("1");
    await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/checkProviders") && r.ok()),
      label("Health check interval").press("Enter"),
    ]);
    await label("Health check interval").fill("900");
    await label("Health check interval").press("Enter");

    await settings("Worktrees");
    const folder = join(project.profile, "Trees");
    await label("Worktree location").fill("trees");
    await label("Worktree location").press("Enter");
    await dialog.getByRole("alert").waitFor();
    await label("Worktree location").fill(folder);
    await label("Worktree location").press("Enter");
    await label("Branch prefix").fill("team/");
    await label("Branch prefix").press("Enter");
    const fromRemote = "Start new worktrees from remote by default";
    assert.equal(await isOn(fromRemote), true);
    await flip(fromRemote);
    await flip(fromRemote);
    await close();
    await title("Manage Worktrees").click();
    await page.locator(".wt-new").click();
    await page.getByText("Latest from remote").waitFor();
    const branch = page.getByLabel("New branch", { exact: true });
    assert.equal(await branch.inputValue(), "team/");
    await branch.fill("team/tags");
    const [created] = await Promise.all([
      page.waitForResponse((r) => r.url().endsWith("/api/openWorktree") && r.ok()),
      page.getByRole("button", { name: "Create and Open" }).click(),
    ]);
    // The new worktree opens as the workspace of a thread in this window. An empty one shows no branch.
    const { root } = (await created.json()) as { root: string };
    assert(root.startsWith(join(folder, "orbit")), root);
    assert.equal(project.git("rev-parse", "team/tags"), project.ahead);
    await page.getByLabel("Message agent").fill("Add tags");
    await page.getByRole("banner").getByRole("button", { name: "Branch: team/tags" }).waitFor();

    await settings("Labs");
    await flip("Boring sidebar (group by project)");
    await flip("Two-line folder rows");
    await page.locator(".threadbar .tb-group").first().waitFor();

    await settings("About");
    await button("View licenses").click();
    await dialog.getByText("T3 Code", { exact: true }).click();
    await dialog.locator("details[open] pre").getByText("Permission is hereby granted").waitFor();

    await settings("Archive");
    await button("Delete " + archived).click();
    const confirm = page.getByRole("alertdialog", { name: "Delete thread?" });
    await Promise.all([
      page.waitForResponse(
        (r) => r.url().endsWith("/api/persist") && !r.request().postData()!.includes(archived),
      ),
      confirm.getByRole("button", { name: "Delete", exact: true }).click(),
    ]);
    await dialog.getByText("No archived threads", { exact: true }).waitFor();

    await reopen(page);
    await checkSaved();
    assert.deepEqual(errors, []);

    async function reopen(page: Page) {
      await page.reload();
      await page.locator(".threadbar").waitFor();
    }
    async function checkSaved() {
      const value = async (name: string, expected: string) =>
        assert.equal(await valueOf(label(name)), expected, name);
      const on = async (name: string, expected = true) => assert.equal(await isOn(name), expected, name);
      assert.equal(await usage.count(), 0);
      await settings("General");
      await value("Time format", "24-hour");
      await on("Terminal close confirmation", false);
      await settings("Appearance");
      await value("Contrast", "50");
      await value("Interface font", "Arial");
      await value("Chat width", "full");
      await value("Effort display", "bars");
      await value("Terminal font size", "18");
      await settings("Chat");
      await value("Tool calls in chat", "hideAll");
      await on("Screen reader window title");
      await settings("Diffs & pull requests");
      await value("Diff layout", "stacked");
      await on("Hide whitespace changes by default", false);
      await value("Default diff file state", "collapsed");
      await settings("Providers");
      await value("Health check interval", "900");
      await settings("Threads", true);
      await value("Reasoning effort", "high");
      await value("Response streaming", "paragraph");
      await value("Days of inactivity before auto-settle", "14");
      await dialog.getByText(/Menu now:.*37 minutes/).waitFor();
      await settings("Worktrees");
      await value("Worktree location", folder);
      await value("Branch prefix", "team/");
      await on(fromRemote);
      await settings("Maintenance");
      await button("Configure advanced background activity").click();
      await value("Git fetch interval in seconds", "1");
      await button("Done").click();
      await settings("Labs");
      await on("Boring sidebar (group by project)");
      await on("Two-line folder rows");
      await settings("Archive");
      await dialog.getByText("No archived threads", { exact: true }).waitFor();
      await close();
      assert.match(await style(".workbench", "font-family"), /^"?Arial/);
    }
  });
}
