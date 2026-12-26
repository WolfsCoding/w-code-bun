// Run after build:web. Picks the branch below the message box: for a new thread, for the worktree
// it starts in and for a thread that runs already. The remote is a local bare repository and the
// agent is a fake. Screenshots go to the folder given, or artifacts/composer-branch.
import assert from "node:assert/strict";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/composer-branch");
await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { git } = project;
const root = await realpath(project.root);
const profile = await realpath(project.profile);
const origin = join(profile, "origin.git");
git("clone", "--bare", "--quiet", root, origin);
git("remote", "add", "origin", origin);
git("push", "--quiet", "origin", "release:colleague/tags");
git("fetch", "--quiet", "origin");
const known = git("rev-parse", "release");
// The remote moved on since the last fetch.
git("--git-dir", origin, "update-ref", "refs/heads/colleague/tags", git("rev-parse", "main"));

let ran = Promise.withResolvers<RunInput>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    emit({ type: "text", value: "Done." });
    ran.resolve(input);
  },
  generate: async () => {
    throw Error("No name");
  },
});
const kept = await fetch(host.origin + "/api/preferences", {
  method: "POST",
  headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
  body: JSON.stringify(["device", { composerContext: true }]),
});
assert(kept.ok);
const browser = await chromium.launch();
const context = await browser.newContext({
  viewport: { width: 1450, height: 900 },
  permissions: ["clipboard-read", "clipboard-write"],
  reducedMotion: "reduce",
});
const page = await context.newPage();
const errors: string[] = [];
try {
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.providers = { codex: true, claude: true };
    json.state.threads[0].pullRequests = [
      {
        ...{ repository: "northstar/orbit", number: 12, title: "Trim the query", draft: false },
        ...{ state: "open", url: "https://github.com/northstar/orbit/pull/12" },
      },
    ];
    await route.fulfill({ response, json });
  });
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const strip = page.locator(".chat-context");
  const button = (name: string | RegExp) => strip.getByRole("button", { name, exact: true });
  const picker = page.getByRole("dialog", { name: "Branch", exact: true });
  const bases = page.getByRole("dialog", { name: "Branch to start from" });
  const option = (name: string) => page.getByRole("option", { name, exact: true });
  const search = page.getByRole("combobox", { name: "Search branches" });
  const gone = () => picker.waitFor({ state: "detached" });
  const place = (name: string) => page.getByRole("menuitemradio", { name, exact: true });
  const current = () => git("branch", "--show-current");
  const send = async (text: string) => {
    ran = Promise.withResolvers();
    await composer.fill(text);
    await composer.press("Enter");
    const input = await ran.promise;
    await page.locator(".answer", { hasText: "Done." }).last().waitFor();
    return input;
  };
  const blank = async () => {
    await page.keyboard.press("Control+n");
    await page.locator(".agent-chat.draft").waitFor();
  };

  await page.goto(host.url);
  await composer.waitFor();
  // A thread that runs already keeps its workspace. Its pull request is one click away.
  await button("Pull request #12: Trim the query").waitFor();
  await strip.getByText("Local checkout").waitFor();
  await button("Branch: main").waitFor();
  await shot("1-started");

  // A new thread lists every branch, with what is special about each.
  await blank();
  await button("Branch: main").click();
  await option("colleague/tags").waitFor({ state: "detached" });
  await option("origin/colleague/tags").waitFor();
  assert.deepEqual(
    (await picker.getByRole("option").allInnerTexts())
      .map((text) => text.replace(/\s+/g, " ").trim())
      .sort(),
    [
      "feature/activity-feed worktree",
      "fix/search-index worktree",
      "main current",
      "origin/colleague/tags remote",
      "release",
    ],
  );
  await shot("2-branches");
  await option("release").click({ button: "right" });
  await page.getByRole("menuitem", { name: "Copy branch name" }).click();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "release");

  // The arrow keys and Enter pick one, and text that matches none makes a new one.
  await search.fill("rele");
  await search.press("Enter");
  await gone();
  await button("Branch: release").waitFor();
  assert.equal(current(), "release");
  await page.keyboard.press("Control+Alt+g");
  await search.fill("fix the search");
  await shot("3-create");
  await option("Create new branch “fix-the-search”").click();
  await gone();
  await button("Branch: fix-the-search").waitFor();
  assert.equal(git("rev-parse", "fix-the-search"), git("rev-parse", "release"));

  // A remote branch gets a local one, and a pull request can be typed.
  await button("Branch: fix-the-search").click();
  await search.fill("#12");
  await option("Check out #12 in a separate worktree").waitFor();
  await shot("4-pull-request");
  await search.fill("colleague");
  await search.press("Enter");
  await button("Branch: colleague/tags").waitFor();
  assert.equal(git("rev-parse", "--abbrev-ref", "@{upstream}"), "origin/colleague/tags");
  assert.equal(git("rev-parse", "HEAD"), known);

  // The branch of another worktree takes the unsent thread there, and back.
  await button("Branch: colleague/tags").click();
  await option("feature/activity-feed").click();
  await button("Workspace: Activity feed").waitFor();
  await button("Branch: feature/activity-feed").waitFor();
  await shot("5-worktree");
  await button("Branch: feature/activity-feed").click();
  await option("colleague/tags").click();
  await button("Workspace: Current checkout").waitFor();
  await button("Branch: colleague/tags").waitFor();
  git("switch", "--quiet", "main");
  git("branch", "--quiet", "-D", "colleague/tags");

  // A new worktree starts from the default branch, or from a remote one as it is there now.
  await button("Workspace: Current checkout").click();
  await place("New worktree").click();
  await button("Start from main").click();
  await option("origin/colleague/tags").waitFor();
  await bases.getByRole("switch", { name: "Start worktree from remote" }).click();
  await strip.getByText("From main (remote)").waitFor();
  await shot("6-bases");
  await option("origin/colleague/tags").click();
  await button("Start from origin/colleague/tags").waitFor();
  await strip.getByText("(remote)").waitFor({ state: "detached" });
  const { cwd } = await send("Sort the tags");
  assert.notEqual(await realpath(cwd), root);
  assert.equal(git("-C", cwd, "rev-parse", "HEAD"), git("rev-parse", "main"));

  // That thread stays where it is, so it cannot take a branch that is open elsewhere.
  await strip.getByRole("button", { name: /^Branch: / }).click();
  await option("fix/search-index").click();
  await picker.getByRole("alert").getByText("This branch is open in the worktree").waitFor();
  await shot("7-elsewhere");
  await option("release").click();
  await gone();
  await button("Branch: release").waitFor();
  assert.equal(git("-C", cwd, "branch", "--show-current"), "release");
  assert.equal(current(), "main");

  // The previous worktree has a shortcut.
  await blank();
  await page.keyboard.press("Control+Alt+x");
  await place("Current checkout").click();
  await button("Branch: main").waitFor();
  await page.keyboard.press("Control+Alt+l");
  await button("Branch: release").waitFor();

  // Light, and as narrow as the panel gets.
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await button("Branch: release").click();
  await option("release").waitFor();
  await shot("8-light");
  await page.keyboard.press("Escape");
  await gone();
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 440, height: 700 });
  await button("Branch: release").click({ trial: true });
  await button(/^Permissions: /).click({ trial: true });
  await shot("9-narrow");
  assert.deepEqual(errors, []);
  console.log("The branch can be picked below the message box. Screenshots: " + shots);
} catch (error) {
  await page.screenshot({ path: join(shots, "failure.png") });
  console.error(errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
