// Run after build:web. One window works on two projects: every thread has its own files,
// search, changes, tabs and shells. Screenshots go to the folder given, or artifacts/projects.
import { chromium, type Page } from "playwright";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve, sep } from "node:path";
import assert from "node:assert/strict";
import { fixture, keepProjectOrder } from "@w-code/testing/fixture";
import { callOverRequests, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { createThread } from "../../../src/app/state";
import type { AddedProject, Info, State, Thread } from "@w-code/contracts";
import type { PullLink } from "@w-code/pulls/model";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/projects");
await mkdir(shots, { recursive: true });
const project = await fixture();
keepProjectOrder(project);
const orbit = await realpath(project.root);
const comet = join(await realpath(project.profile), "comet");
await mkdir(join(comet, "lib"), { recursive: true });
await Bun.write(join(comet, "README.md"), "# Comet\n");
await Bun.write(join(comet, "lib/rocket.ts"), "export const launchWindow = 3;\n");
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(cwd: string, ...args: string[]) {
  const settings = ["user.name=Test", "user.email=test@example.invalid", "commit.gpgSign=false"];
  const result = Bun.spawnSync(
    ["git", ...settings.flatMap((item) => ["-c", item]), "-c", "core.autocrlf=false", ...args],
    { cwd, env },
  );
  assert.equal(result.exitCode, 0, result.stderr.toString());
}
for (const root of [orbit, comet]) {
  git(root, "init", "-qb", "main");
  git(root, "add", ".");
  git(root, "commit", "-qm", "Fixture");
}
await Bun.write(join(orbit, "src/project.ts"), "export interface Project { name: string }\n");
await Bun.write(join(comet, "lib/rocket.ts"), "export const launchWindow = 5;\n");

const runs: { cwd: string; prompt: string }[] = [];
const agent: NonNullable<Parameters<typeof startHost>[0]["run"]> = (input, emit) => {
  runs.push({ cwd: input.cwd, prompt: input.prompt });
  return runAgentWith(input, emit, [
    process.execPath,
    repoPath("packages/agents/src/fixtures/fake-cli.ts"),
    input.provider,
    input.prompt.endsWith("hold") ? "hang" : "ok",
  ]);
};
// No folder is named at start: the saved projects open, and nothing asks for a folder.
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  terminal: true,
  run: agent,
});
const empty = startHost({ database: join(project.profile, "empty.sqlite"), assets: repoPath("dist") });
let nested: ReturnType<typeof startHost> | undefined;
const browser = await chromium.launch();
const errors: string[] = [];
async function open(url: string, clock = false) {
  const page = await browser.newPage({ viewport: { width: 1450, height: 850 } });
  page.setDefaultTimeout(6000);
  await callOverRequests(page);
  if (clock) await page.clock.install();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(url);
  return page;
}
function parts(page: Page) {
  const bar = page.locator(".threadbar");
  const rail = page.getByRole("navigation", { name: "Thread Tools" });
  const shell = page.locator(".term-session:visible textarea:focus");
  return {
    thread: (name: string) => bar.getByRole("button", { name, exact: true }),
    row: (name: string) => bar.locator("[data-thread]").filter({ hasText: name }),
    tool: (name: string) => rail.getByRole("button", { name, exact: true }),
    footer: (name: string) => page.locator("footer").getByRole("button", { name, exact: true }),
    file: (path: string) => page.locator('.explorer:visible [data-item-path="' + path + '"]'),
    // A tab's name is followed by its git status when the file has changes.
    tabs: async () =>
      (await page.locator(".editor-pane .tab > button:first-child").allInnerTexts()).map((text) =>
        text.split("\n")[0].trim(),
      ),
    status: page.locator(".search-status:visible"),
    change: (path: string) => page.getByRole("button", { name: "Show Changes " + path, exact: true }),
    panel: page.locator(".panel-view:visible"),
    terminal: page.locator(".term-panel"),
    composer: page.getByLabel("Message agent"),
    // The chat without a selected thread has no actions for one.
    idle: page.locator('.agent-chat:not(:has(.chat-head strong[aria-haspopup="menu"]))'),
    async command(line: string) {
      await shell.waitFor();
      await page.keyboard.insertText(line);
      await page.keyboard.press("Enter");
    },
    async removeProject(name: string) {
      await page.keyboard.press("Control+Shift+p");
      await page.getByRole("combobox", { name: "Type a command" }).fill("Remove Project");
      await page.keyboard.press("Enter");
      await page.getByRole("combobox", { name: "Remove project" }).fill(name);
      await page.keyboard.press("Enter");
      await page.getByRole("button", { name: "Remove project", exact: true }).click();
    },
    async addProject(path: string) {
      await page.keyboard.press("Control+o");
      const folder = page.getByRole("combobox", { name: "Add project", exact: true });
      await folder.fill(path);
      await folder.press("Enter");
    },
    // Rows wrap long paths, and the text content joins them again.
    printed: (text: string) =>
      page.waitForFunction(
        (text) =>
          Array.from(document.querySelectorAll(".term-session .xterm-rows")).some(
            (rows) =>
              rows.getClientRects().length &&
              rows.textContent?.replaceAll("\u00a0", " ").toLowerCase().includes(text),
          ),
        text.toLowerCase(),
      ),
    async shot(name: string) {
      await page.mouse.move(2, 2);
      await page.evaluate(() => document.fonts.ready);
      await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
    },
  };
}
try {
  const page = await open(host.url);
  const ui = parts(page);
  const editor = page.getByRole("textbox", { name: /Code editor/ });
  const first = "Improve project search";

  // The profile was written by a build with one project per window. Its folder is now a
  // project, its threads are listed, and the thread it had open is selected.
  await ui.thread(first).waitFor();
  await ui.footer("orbit").waitFor();
  assert.equal(await page.locator(".threadbar [data-thread]").count(), 5);
  assert.deepEqual(await ui.tabs(), ["search.ts", "project.ts"]);
  assert.equal(await page.locator(".wc-titlebar .wc-workspace").count(), 0, "project selector");
  assert.equal(await page.getByRole("button", { name: "Select Projects" }).count(), 0);
  await ui.shot("01-saved-project");

  // Add a second project. Its first thread is selected and works in the new folder.
  await page.keyboard.press("Control+o");
  const folder = page.getByRole("combobox", { name: "Add project", exact: true });
  await folder.fill(comet);
  await folder.press("Enter");
  await ui.footer("comet").waitFor();
  await page.locator(".tab").filter({ hasText: "README.md" }).waitFor();
  await ui.composer.fill("comet draft");
  assert.match(await ui.row(first).innerText(), /orbit/);
  await ui.tool("Thread Files").click();
  await ui.file("lib/").click();
  await ui.file("lib/rocket.ts").click();
  await page.locator(".tab").filter({ hasText: "rocket.ts" }).waitFor();
  assert.equal(await ui.file("src/").count(), 0, "orbit files in comet's explorer");
  await ui.tool("Search in Files").click();
  await page.getByLabel("Search in comet").fill("launchWindow");
  await page.getByLabel("Search in comet").press("Enter");
  await ui.status.getByText("1 result in 1 file").waitFor();
  await ui.tool("Git Changes").click();
  await ui.change("lib/rocket.ts").waitFor();
  assert.equal(await ui.change("src/project.ts").count(), 0, "orbit changes in comet");
  // Opening a first terminal beside all three panels used to crash the page.
  await ui.tool("Thread Terminal").click();
  await ui.command('cd lib; echo "cwd=$PWD"');
  await ui.printed("cwd=" + join(comet, "lib"));
  await ui.shot("02-second-project");

  // The first thread still has its own project, tabs and panels, and no terminal yet.
  // The sidebar lists what was only written once it is left.
  assert.equal(await ui.row("comet draft").count(), 0);
  await ui.thread(first).click();
  await ui.footer("orbit").waitFor();
  assert.match(await ui.row("comet draft").innerText(), /comet\s+comet draft/);
  assert.deepEqual(await ui.tabs(), ["search.ts", "project.ts"]);
  await ui.terminal.waitFor({ state: "hidden" });
  await ui.tool("Thread Files").click();
  await ui.file("src/").waitFor();
  assert.equal(await ui.file("lib/").count(), 0, "comet files in orbit's explorer");
  await ui.tool("Thread Terminal").click();
  await ui.command('echo "cwd=$PWD"');
  await ui.printed("cwd=" + orbit);
  await ui.tool("Search in Files").click();
  await page.getByLabel("Search in orbit").fill("launchWindow");
  await page.getByLabel("Search in orbit").press("Enter");
  await ui.status.getByText("No results found.").waitFor();
  await page.getByLabel("Search in orbit").fill("SearchOptions");
  await ui.status.getByText(/results in 1 file/).waitFor();
  await ui.tool("Git Changes").click();
  await ui.change("src/project.ts").waitFor();
  assert.equal(await ui.change("lib/rocket.ts").count(), 0, "comet changes in orbit");
  await ui.change("src/project.ts").click();
  await page.getByLabel("Changes preview").waitFor();
  await ui.shot("03-first-project");

  // Coming back, the second thread is as it was left: panel, query and results, tabs, and
  // the same shell, still in the folder it moved to.
  await ui.thread("comet draft").click();
  await ui.footer("comet").waitFor();
  await ui.change("lib/rocket.ts").waitFor();
  assert.equal(await page.getByLabel("Changes preview").count(), 0, "orbit's diff in comet");
  assert.deepEqual(await ui.tabs(), ["README.md", "rocket.ts"]);
  assert.match(await editor.inputValue(), /launchWindow = 5/);
  await ui.tool("Search in Files").click();
  assert.equal(await page.getByLabel("Search in comet").inputValue(), "launchWindow");
  await ui.status.getByText("1 result in 1 file").waitFor();
  await ui.terminal.waitFor();
  await page.locator(".term-session:visible .xterm-helper-textarea").focus();
  await ui.command('echo "again=$PWD"');
  await ui.printed("again=" + join(comet, "lib"));
  await ui.shot("04-second-project-again");

  // And so is the first: its diff, its query and its shell.
  await ui.thread(first).click();
  await ui.footer("orbit").waitFor();
  await page.getByLabel("Changes preview").waitFor();
  await ui.change("src/project.ts").waitFor();
  await ui.printed("cwd=" + orbit);
  await ui.tool("Search in Files").click();
  assert.equal(await page.getByLabel("Search in orbit").inputValue(), "SearchOptions");
  await ui.status.getByText(/results in 1 file/).waitFor();

  // Agents run in both projects at once, each in its own folder.
  await ui.tool("Conversation").click();
  await ui.composer.fill("orbit hold");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).waitFor();
  await ui.thread("comet draft").click();
  await ui.tool("Conversation").click();
  await ui.composer.fill("comet go");
  await page.getByRole("button", { name: "Send message", exact: true }).click();
  await page.locator(".answer").filter({ hasText: "prompt=" }).waitFor();
  await ui.shot("05-agents-in-both");
  await ui.thread(first).click();
  await page.getByRole("button", { name: "Stop agent", exact: true }).click();
  await page.getByText("Stopped", { exact: true }).waitFor();
  const ran = (suffix: string) => runs.find((run) => run.prompt.endsWith(suffix))?.cwd;
  assert.equal(ran("orbit hold"), orbit);
  assert.equal(ran("comet go"), comet);

  // Removing the selected thread's project leaves no thread selected. Nothing of a workspace
  // is reachable then, by button or by shortcut. The folder itself is untouched.
  await ui.thread("comet go").click();
  await ui.footer("comet").waitFor();
  await ui.removeProject("comet");
  await ui.idle.getByText("What should we build in orbit?").waitFor();
  await ui.thread("comet go").waitFor({ state: "detached" });
  await ui.thread(first).waitFor();
  for (const name of ["Thread Files", "Search in Files", "Git Changes"])
    assert(await ui.tool(name).isDisabled(), name + " without a thread");
  assert.equal(await ui.tool("Thread Terminal").count(), 0);
  for (const keys of ["Control+Shift+e", "Control+Shift+f", "Control+Shift+g", "Control+j", "Control+p"])
    await page.keyboard.press(keys);
  await ui.idle.getByText("What should we build in orbit?").waitFor();
  assert.equal(await ui.panel.count(), 0, "a panel without a thread");
  assert.equal(await page.locator(".wc-branch").count(), 0, "a branch without a thread");
  assert.equal(await page.locator(".term-panel:visible").count(), 0, "a terminal without a thread");
  assert.equal(await page.locator("dialog[open]").count(), 0, "a dialog without a thread");
  assert.equal(await page.locator("footer button").count(), 0);
  assert(existsSync(join(comet, "lib/rocket.ts")));
  await ui.shot("06-no-thread");

  // Adding the folder again brings its thread back, with the conversation.
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") && response.request().postDataJSON()[1].includes(comet),
  );
  await ui.idle.getByRole("button", { name: "orbit", exact: true }).click();
  await page.getByRole("option", { name: "Add project", exact: true }).click();
  await folder.fill(comet);
  await folder.press("Enter");
  await ui.footer("comet").waitFor();
  await page.locator(".answer").filter({ hasText: "prompt=" }).waitFor();
  assert.deepEqual(await ui.tabs(), ["README.md", "rocket.ts"]);
  await saved;
  await page.reload();
  await ui.footer("comet").waitFor();
  await ui.thread(first).waitFor();
  await ui.shot("07-project-back");

  // A new thread starts with the permission mode saved for its own project.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Threads", exact: true }).click();
  await settings.getByLabel("Project scope", { exact: true }).click();
  await page.getByRole("option", { name: "comet", exact: true }).click();
  const overridden = page.waitForResponse(
    (response) => response.url().endsWith("/api/preferences") && response.ok(),
  );
  await settings.getByLabel("Default permissions", { exact: true }).click();
  await page.getByRole("option", { name: /^Supervised/ }).click();
  await overridden;
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  const permission = tip(page, "Permissions");
  await page.keyboard.press("Control+n");
  await page.getByText(/^What should we build in/).waitFor();
  await ui.footer("comet").waitFor();
  assert.equal((await permission.textContent())?.trim(), "Supervised");
  await ui.thread(first).click();
  await ui.footer("orbit").waitFor();
  // The pointer still rests on the row, under its tooltip. The shortcut works all the same.
  await page.keyboard.press("Control+n");
  await page.getByText(/^What should we build in/).waitFor();
  await ui.footer("orbit").waitFor();
  assert.equal((await permission.textContent())?.trim(), "Full access");

  // The sidebar header filters the list by project. The selected thread is orbit's.
  const bar = page.locator(".threadbar");
  const filter = bar.getByRole("button", { name: /^Projects/ });
  const create = bar.getByRole("button", { name: "New Thread", exact: true });
  const scopeMenu = page.getByRole("dialog", { name: "Projects", exact: true });
  const picker = page.getByRole("dialog", { name: "New thread in", exact: true });
  const find = page.getByRole("combobox", { name: "Search projects" });
  const option = (name: string | RegExp) => page.getByRole("option", { name, exact: true });
  const options = () => page.locator('[role="option"] span.clip').allTextContents();
  const active = () =>
    find.evaluate(
      (field) =>
        document.getElementById(field.getAttribute("aria-activedescendant")!)?.querySelector("span.clip")
          ?.textContent,
    );
  const heading = (name: string) => page.locator(".tb-heading > .clip", { hasText: name });
  const rowsOf = (name: string) =>
    bar
      .locator("[data-thread]")
      .filter({ has: heading(name) })
      .count();
  const listed = async () =>
    [...new Set(await bar.locator("[data-thread] .tb-heading > .clip").allTextContents())].sort();
  const scopeSaved = (count: number) =>
    page.waitForResponse(
      (response) =>
        response.url().endsWith("/api/persist") &&
        (response.request().postDataJSON()[0].projectScope?.length ?? 0) === count,
    );
  assert.deepEqual(await listed(), ["comet", "orbit"]);
  assert.equal(await filter.getAttribute("aria-label"), "Projects");
  await filter.click();
  assert(await find.evaluate((field) => field === document.activeElement));
  assert.deepEqual(await options(), ["Add project", "All projects", "orbit", "comet"]);
  assert.equal(await option("All projects").getAttribute("aria-selected"), "true");
  assert.equal(await active(), "All projects");
  const edge = (await filter.boundingBox())!;
  const box = (await scopeMenu.boundingBox())!;
  assert(Math.abs(box.x - edge.x) < 1, "the filter popup starts at its button");
  assert(Math.abs(box.y - (edge.y + edge.height + 4)) < 1);
  assert.equal(box.width, 288);
  await find.fill("nothing like this");
  await scopeMenu.getByText("No matching projects.").waitFor();
  await find.fill("COM");
  assert.deepEqual(await options(), ["comet"]);
  const filtered = scopeSaved(1);
  await find.press("Enter");
  await scopeMenu.waitFor({ state: "detached" });
  assert.deepEqual(await listed(), ["comet"]);
  assert.equal(await filter.getAttribute("aria-label"), "Projects: comet");
  assert(await filter.evaluate((button) => button === document.activeElement));
  await filtered;
  await page.reload();
  await ui.footer("orbit").waitFor();
  assert.deepEqual(await listed(), ["comet"], "the filter after a reload");
  assert.equal(await filter.getAttribute("aria-label"), "Projects: comet");

  // Ctrl+N stays inside the filter, though the selected thread is orbit's.
  const comets = await rowsOf("comet");
  await page.keyboard.press("Control+n");
  await page.getByText(/^What should we build in/).waitFor();
  await ui.footer("comet").waitFor();
  assert.equal(await rowsOf("comet"), comets);
  assert.deepEqual(await ui.tabs(), []);
  // A new project thread can browse without creating a draft in the list.
  assert(await ui.tool("Thread Files").isEnabled());
  await ui.tool("Thread Files").click();
  // Its row moves down once the folder above it opens.
  await ui.file("lib/rocket.ts").waitFor();
  await ui.file("README.md").click();
  await page.locator(".tab").filter({ hasText: "README.md" }).waitFor();
  await ui.tool("Conversation").click();
  await ui.composer.fill("");
  await page.keyboard.press("Control+[");
  await ui.footer("orbit").waitFor();

  // So does New Thread, which starts in the one project in scope.
  const hint = "New Thread\nNew thread in current project: Shift+click or";
  assert.equal(await create.getAttribute("data-tip"), hint);
  await create.hover();
  const shownTip = page.locator(".wc-tooltip:popover-open");
  await shownTip.getByText("Shift+click or").waitFor();
  assert.deepEqual(await shownTip.locator("kbd").allInnerTexts(), ["Ctrl", "N"]);
  await create.click();
  await ui.footer("comet").waitFor();
  assert.equal(await rowsOf("comet"), comets);
  assert.equal(await picker.count(), 0);
  // It starts over without the file that was open in the new thread nothing was typed into.
  await page.locator(".tab").waitFor({ state: "detached" });

  // Shift+click adds a second project to the filter and keeps the popup open.
  await filter.click();
  assert.equal(await active(), "comet");
  await option("orbit").click({ modifiers: ["Shift"] });
  await page.locator('[role="option"][aria-selected="true"]').nth(1).waitFor();
  assert.equal(await option("All projects").getAttribute("aria-selected"), "false");
  assert.equal(await scopeMenu.locator(".tb-pick-mark .lunicon-check").count(), 2);
  assert.deepEqual(await listed(), ["comet", "orbit"]);
  assert.equal(await filter.getAttribute("aria-label"), "Projects: orbit, comet");
  await option("comet").hover();
  await ui.shot("09-project-filter");
  await find.press("Escape");
  await scopeMenu.waitFor({ state: "detached" });

  // With two projects in scope, Shift+click starts a thread in the selected thread's project.
  // Orbit comes first in the list, so this is not just the first project in scope.
  const intro = (name: string) => page.getByText("What should we build in " + name + "?").waitFor();
  await ui.thread("comet go").click();
  await page.locator(".answer").waitFor();
  await create.click({ modifiers: ["Shift"] });
  await intro("comet");
  assert.equal(await picker.count(), 0);
  await ui.footer("comet").waitFor();

  // A plain click asks for the project. The selected thread's project leads the list.
  await create.click();
  assert(await find.evaluate((field) => field === document.activeElement));
  assert.deepEqual(await options(), ["comet", "No project", "orbit"]);
  assert.deepEqual(await picker.locator("small").allTextContents(), [
    "Current · Local · " + comet,
    "Local · " + orbit,
  ]);
  assert(await picker.evaluate((node) => node.matches("dialog:modal")));
  const bounds = (await picker.boundingBox())!;
  assert.equal(bounds.width, 576);
  assert(Math.abs(bounds.x + bounds.width / 2 - page.viewportSize()!.width / 2) < 1);
  await ui.shot("10-new-thread-picker");
  assert.equal(await active(), "comet");
  await find.press("ArrowDown");
  assert.equal(await active(), "No project");
  await find.press("ArrowDown");
  assert.equal(await active(), "orbit");
  await find.press("ArrowDown");
  assert.equal(await active(), "comet");
  await find.press("ArrowUp");
  await find.press("Enter");
  await picker.waitFor({ state: "detached" });
  await ui.footer("orbit").waitFor();
  await intro("orbit");
  // The picker also searches the folder. Only comet's path has this piece.
  await create.click();
  assert.deepEqual(await options(), ["orbit", "No project", "comet"]);
  await find.fill(sep + "com");
  assert.deepEqual(await options(), ["comet"]);
  assert.deepEqual(await picker.locator('[role="option"] kbd').allTextContents(), ["Ctrl", "1"]);
  await find.press("Control+1");
  await ui.footer("comet").waitFor();
  await intro("comet");
  await create.click();
  await picker.waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  assert(await create.evaluate((button) => button === document.activeElement));
  await ui.footer("comet").waitFor();
  await create.click();
  await picker.getByRole("button", { name: "Back" }).click();
  await page.getByRole("combobox", { name: "Type a command" }).waitFor();
  await page.keyboard.press("Escape");
  await create.click();
  await page.mouse.click(10, 10);
  await picker.waitFor({ state: "detached" });

  // Shift+Enter toggles a project from the keyboard, and "All projects" clears the filter.
  await filter.press("Enter");
  assert.equal(await active(), "orbit");
  await find.press("Shift+Enter");
  await page.locator('[role="option"][aria-selected="true"]').nth(1).waitFor({ state: "detached" });
  assert.deepEqual(await listed(), ["comet"]);
  await find.press("ArrowUp");
  assert.equal(await active(), "All projects");
  const cleared = scopeSaved(0);
  await find.press("Enter");
  await scopeMenu.waitFor({ state: "detached" });
  assert.deepEqual(await listed(), ["comet", "orbit"]);
  assert.equal(await filter.getAttribute("aria-label"), "Projects");
  await cleared;

  // "Add project" in the filter popup adds a folder.
  const nova = join(await realpath(project.profile), "nova");
  await mkdir(nova);
  await Bun.write(join(nova, "README.md"), "# Nova\n");
  await filter.click();
  await option("Add project").click();
  await scopeMenu.waitFor({ state: "detached" });
  await folder.fill(nova);
  await folder.press("Enter");
  await ui.footer("nova").waitFor();
  await filter.click();
  assert.deepEqual(await options(), ["Add project", "All projects", "orbit", "comet", "nova"]);
  await page.keyboard.press("Escape");
  await ui.removeProject("nova");
  await ui.idle.getByText("What should we work on?").waitFor();
  await filter.click();
  assert.deepEqual(await options(), ["Add project", "All projects", "orbit", "comet"]);
  await page.keyboard.press("Escape");
  assert(existsSync(join(nova, "README.md")));

  // The mode stays with the project when it is removed and added again in a later session.
  await ui.removeProject("comet");
  await ui.thread("comet go").waitFor({ state: "detached" });
  await page.reload();
  await ui.thread(first).waitFor();
  await ui.addProject(comet);
  await ui.footer("comet").waitFor();
  await page.keyboard.press("Control+n");
  await page.getByText("What should we build in comet?").waitFor();
  await ui.footer("comet").waitFor();
  assert.equal((await permission.textContent())?.trim(), "Supervised");

  // A new profile starts with no projects and no threads.
  const blank = await open(empty.url);
  // A new profile starts on the setup page.
  await blank
    .getByRole("region", { name: "Welcome" })
    .getByRole("button", { name: /^Start/ })
    .click();
  const start = parts(blank);
  await start.idle.getByText("What should we work on?").waitFor();
  await blank.getByText("No projects yet.").waitFor();
  assert.equal(await blank.getByRole("button", { name: /^Projects/ }).count(), 0);
  assert(await blank.locator(".threadbar").getByRole("button", { name: "New Thread" }).isDisabled());
  await start.idle.getByRole("button", { name: "No project", exact: true }).waitFor();
  for (const name of ["Thread Files", "Search in Files", "Git Changes"])
    assert(await start.tool(name).isDisabled(), name + " without a project");
  await start.shot("08-no-projects");

  // A Git worktree can be a project of its own and the workspace of a thread of the project
  // it belongs to. This profile has both, with unsaved text in the worktree.
  const side = join(await realpath(project.profile), "side");
  git(orbit, "worktree", "add", "-qb", "side", side);
  nested = startHost({
    database: join(project.profile, "nested.sqlite"),
    assets: repoPath("dist"),
    terminal: true,
  });
  const { origin, url } = nested;
  async function seed<T>(method: string, ...args: unknown[]): Promise<T> {
    const response = await fetch(origin + "/api/" + method, {
      method: "POST",
      headers: { origin, authorization: "Bearer " + new URL(url).hash.slice(1) },
      body: JSON.stringify(args),
    });
    assert(response.ok, method + ": " + (await response.clone().text()));
    return response.json();
  }
  const added = async (root: string) => (await seed<AddedProject>("addProject", root)).project.id;
  const [inOrbit, inSide, inComet] = [await added(orbit), await added(side), await added(comet)];
  const titled = (
    title: string,
    home: Pick<Thread, "project" | "worktree">,
    extra?: Partial<Thread>,
  ) => ({
    ...createThread("codex", home),
    title,
    ...extra,
  });
  const sideThread = titled(
    "Side thread",
    { project: inOrbit, worktree: side },
    { tabs: ["src/project.ts"], active: "src/project.ts" },
  );
  const disk = await seed<{ text: string; version: string }>("read", side, "src/project.ts");
  const unsaved = "// not saved yet\n" + disk.text;
  const pull: PullLink = {
    repository: "wolf/comet",
    number: 7,
    title: "Comet pull",
    url: "https://github.com/wolf/comet/pull/7",
    state: "open",
    draft: false,
  };
  await seed("preferences", "device", { autoSettleMerged: true });
  const seeded: State = {
    ...(await seed<Info>("init")).state,
    current: sideThread.id,
    threads: [
      sideThread,
      titled("Main thread", { project: inOrbit }),
      titled("Checkout thread", { project: inSide }),
      // Archived, and its worktree was removed since.
      titled("Gone thread", { project: inOrbit, worktree: side + "-gone" }, { archivedAt: 1 }),
      titled("Comet thread", { project: inComet }, { pullRequests: [pull] }),
    ],
    recovery: { [side]: { "src/project.ts": { ...disk, text: unsaved, saved: disk.text } } },
  };
  await seed("persist", seeded, [inOrbit, inSide, inComet]);
  // Comet was removed in that session. Its thread waits in its saved row.
  await seed("removeProject", inComet);
  const second = await open(nested.url, true);
  const at = parts(second);
  const code = second.getByRole("textbox", { name: /Code editor/ });
  const edited = second.locator(".tab").filter({ hasText: "project.ts" }).locator(".dot");
  await edited.waitFor();
  assert.equal(await code.inputValue(), unsaved);
  await at.tool("Thread Terminal").click();
  await at.command('echo "cwd=$PWD"');
  await at.printed("cwd=" + side);

  // Removing the worktree's project leaves the other thread its unsaved text and its shell.
  // The shell has the keyboard, so leave it before using a shortcut of the app.
  await second.getByLabel("Filter projects and threads").focus();
  await at.removeProject("side");
  await at.thread("Checkout thread").waitFor({ state: "detached" });
  await second.locator(".term-session:visible .xterm-helper-textarea").focus();
  await at.command('echo "still=$PWD"');
  await at.printed("still=" + side);
  assert.equal(await second.locator(".term-exit").count(), 0, "the shell ended with the project");
  await edited.waitFor();
  assert.equal(await code.inputValue(), unsaved);
  const kept = second.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      (response.request().postDataJSON()[0] as State).threads.some((t) => t.draft === "still here"),
  );
  await at.composer.fill("still here");
  const { recovery }: State = (await kept).request().postDataJSON()[0];
  assert.equal(recovery?.[side]?.["src/project.ts"]?.text, unsaved);
  // Adding the worktree again as a project does not replace the text either.
  await at.addProject(side);
  await at.thread("Checkout thread").waitFor();
  await at.thread("Side thread").click();
  await edited.waitFor();
  assert.equal(await code.inputValue(), unsaved);
  await at.shot("09-worktree-project");

  // A thread whose folder is gone can still be deleted.
  await second.keyboard.press("Control+,");
  const preferences = second.getByRole("dialog", { name: "Settings" });
  await preferences.getByRole("button", { name: "Archive", exact: true }).click();
  await preferences.getByRole("button", { name: "Delete Gone thread", exact: true }).click();
  await second
    .getByRole("alertdialog", { name: "Delete thread?" })
    .getByRole("button", { name: "Delete", exact: true })
    .click();
  await preferences.getByText("No archived threads", { exact: true }).waitFor();
  await preferences.getByRole("button", { name: "Close", exact: true }).click();

  // Comet is added again, and before its threads arrive the dialog is closed and another folder is
  // added. The save in between leaves comet's saved thread alone.
  const extra = join(await realpath(project.profile), "extra");
  await mkdir(extra);
  const [answered, release] = [Promise.withResolvers<void>(), Promise.withResolvers<void>()];
  await second.route("**/api/addProject", async (route) => {
    const response = await route.fetch();
    if (route.request().postDataJSON()[0] === comet) {
      answered.resolve();
      await release.promise;
    }
    await route.fulfill({ response });
  });
  await at.addProject(comet);
  await answered.promise;
  const between = second.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      (response.request().postDataJSON()[1] as string[]).some((id) => id.endsWith("extra")),
  );
  await second.keyboard.press("Escape");
  await at.addProject(extra);
  await at.footer("extra").waitFor();
  assert((await between).ok());
  const titles = (await seed<Info>("init")).state.threads.map((thread) => thread.title);
  assert(titles.includes("Comet thread"), "comet's saved thread after a save without it");
  release.resolve();
  // A project that arrives after its dialog was closed is listed and not switched to.
  await second.getByText("Added comet.").waitFor();
  await at.footer("extra").waitFor();
  await at.thread("Comet thread").click();
  await at.footer("comet").waitFor();

  // The pull request of a thread in a project added in this session is followed like any other.
  await second.route("**/api/pullLinks", (route) =>
    route.request().postDataJSON()[0] === inComet
      ? route.fulfill({ json: [{ ...pull, state: "merged" }] })
      : route.abort(),
  );
  const merged = second.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      (response.request().postDataJSON()[0] as State).threads.some(
        (t) => t.title === "Comet thread" && t.settled,
      ),
  );
  await second.clock.fastForward(300_000);
  assert((await merged).ok());

  // Two projects that together hold more than one request can carry are both still saved.
  await second.close();
  const everything = (await seed<Info>("init")).state;
  const text = "x".repeat(17 * 1024 * 1024);
  for (const id of [inOrbit, inComet]) {
    const long = titled("Long thread", { project: id }, { messages: [{ role: "user", text }] });
    const threads = [...everything.threads.filter((thread) => thread.project === id), long];
    await seed("persist", { ...everything, threads }, [id]);
  }
  const third = await open(nested.url);
  const stored = third.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      (response.request().postDataJSON()[0] as State).threads.some((t) => t.draft === "all saved"),
  );
  await parts(third).thread("Main thread").click();
  await parts(third).composer.fill("all saved");
  assert((await stored).ok());

  assert.deepEqual(errors, []);
  console.log(
    "Projects passed: saved project without a folder, add, per-thread files, search, changes, diff, tabs and shells, agents in two projects, no thread selected, remove, re-add, reload, permission defaults per project, the project filter and New Thread with its project picker, an empty profile, a worktree that is also a project and deleting a thread whose folder is gone.",
  );
} finally {
  await browser.close();
  await Promise.all([host.close(), empty.close(), nested?.close()]);
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
