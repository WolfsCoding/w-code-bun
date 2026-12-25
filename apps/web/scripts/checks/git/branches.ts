// Run after build:web. Uses the title bar's branch menu through the real host and Git. The remote is
// a local bare repository.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const { root, profile } = project;
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function gitIn(cwd: string, ...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
}
const git = (...args: string[]) => gitIn(root, ...args);
const write = (path: string, content: string) => Bun.write(join(root, path), content);
async function commit(path: string, content: string) {
  await write(path, content);
  git("add", ".");
  git("commit", "-m", "Change " + path);
}
const origin = join(profile, "origin.git");
gitIn(profile, "init", "--bare", "-b", "main", origin);
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
git("remote", "add", "origin", origin);
await commit("README.md", "# Orbit\n");
git("tag", "v1.0.0");
git("push", "--quiet", "origin", "main:feat/remote-only");
git("push", "--quiet", "--set-upstream", "origin", "main");
git("switch", "--create", "ux/improvements");
await commit("README.md", "# Orbit, improved\n");
git("switch", "--create", "feat/tags", "main");
await commit("src/tags.ts", "export type Tag = string;\n");
git("push", "--quiet", "--set-upstream", "origin", "feat/tags");
await commit("src/tags.ts", "export type Tag = string;\nexport const none: Tag[] = [];\n");
git("switch", "--create", "feat/a-long-branch-name-for-the-search-of-projects", "main");
git("worktree", "add", "--quiet", "-b", "agent/busy", join(profile, "tree"));
git("switch", "main");

const host = startHost({ ...project, assets: repoPath("dist") });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1400, height: 800 } });
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") failures.push(e.message);
  });
  page.setDefaultTimeout(6000);
  const menu = page.getByRole("dialog", { name: "Git branches" });
  const search = menu.getByRole("combobox");
  const row = (name: string) => menu.getByRole("treeitem", { name, exact: true });
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const on = (name: string) => page.getByRole("button", { name: "Branch: " + name, exact: true });
  const press = (key: string) => page.keyboard.press(key);
  const gone = () => menu.waitFor({ state: "detached" });
  const capture = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const outline = () =>
    menu
      .getByRole("treeitem")
      .evaluateAll((rows) =>
        rows
          .filter((node) => node.ariaExpanded || node.hasAttribute("aria-haspopup"))
          .map((node) => node.ariaLevel + " " + node.ariaLabel),
      );
  await page.goto(host.url);
  await tip(page, "Source Control").click();

  // Recent branches show first, in folders. The rest is folded.
  await on("main").click();
  await row("main").waitFor();
  assert.deepEqual(await outline(), [
    "1 Recent",
    "2 main",
    "2 feat",
    "3 feat/a-long-branch-name-for-the-search-of-projects",
    "3 feat/tags",
    "2 ux",
    "3 ux/improvements",
    "1 Local",
    "1 Remote",
    "1 Tags",
  ]);
  assert.equal(await row("feat/tags").getByLabel("1 ahead").count(), 1);
  assert(await row("feat/tags").getByText("origin/feat/tags").isVisible());
  await capture("menu");
  await row("Remote").click();
  await row("Tags").click();
  await row("v1.0.0").scrollIntoViewIfNeeded();
  await row("origin/feat/remote-only").hover();
  await capture("remote");

  // A favorite leads its group, also after the menu closes.
  await row("ux/improvements").hover();
  await capture("favorite");
  await menu.getByRole("button", { name: "Favorite ux/improvements" }).first().click();
  await press("Escape");
  await gone();
  await on("main").click();
  await row("main").waitFor();
  assert.deepEqual((await outline()).slice(1, 5), ["2 main", "2 ux", "3 ux/improvements", "2 feat"]);
  await menu.getByRole("button", { name: "Options" }).click();
  await capture("options");
  await page.getByRole("menuitemradio", { name: "Group by Folder" }).click();
  await row("feat").waitFor({ state: "detached" });
  await menu.getByRole("button", { name: "Options" }).click();
  await page.getByRole("menuitemradio", { name: "Group by Folder" }).click();
  await row("feat").waitFor();

  // Git keeps a checkout from overwriting an edit. The keyboard works everywhere.
  await write("README.md", "# Orbit, edited\n");
  await search.fill("improve");
  await row("ux/improvements").waitFor();
  await press("Enter");
  await item("Checkout").waitFor();
  await capture("branch");
  await press("Enter");
  await menu.getByRole("alert").getByText("its own version of README.md").waitFor();
  await capture("refused");
  assert.equal(git("branch", "--show-current"), "main");
  await search.fill("busy");
  await row("agent/busy").click();
  assert(await page.getByRole("menuitem", { name: "Checkout" }).isDisabled());
  await press("Escape");
  await menu.waitFor();

  // A new branch takes the edit along.
  await search.fill("");
  await row("New Branch…").click();
  await menu.getByLabel("New branch name").fill("fix the search");
  await capture("new");
  await press("Enter");
  await on("fix-the-search").waitFor();
  await gone();
  assert.equal(git("status", "--short"), "M README.md");

  // Unsaved text would be left behind on the wrong branch.
  git("checkout", "--", ".");
  await page.locator(".tab").getByText("search.ts", { exact: true }).click();
  const editor = page.locator(".we-input").first();
  await editor.click();
  await page.keyboard.type("x");
  await page.locator(".dot").waitFor();
  await on("fix-the-search").click();
  await row("feat/tags").click();
  await item("Checkout").click();
  await menu.getByText("Save your unsaved files first.").waitFor();
  await press("Escape");
  await gone();
  await editor.click();
  await press("Control+z");
  await page.locator(".dot").waitFor({ state: "detached" });

  // Merge, push and fetch.
  await on("fix-the-search").click();
  await row("feat/tags").click();
  await item("Merge “feat/tags” into “fix-the-search”").click();
  await gone();
  assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "feat/tags"));
  await on("fix-the-search").click();
  await row("Push").click();
  await menu.getByText("Pushed to origin/fix-the-search.").waitFor();
  assert.equal(gitIn(origin, "rev-parse", "fix-the-search"), git("rev-parse", "HEAD"));
  gitIn(origin, "branch", "from-a-colleague", "main");
  await menu.getByRole("button", { name: "Fetch" }).click();
  await menu.getByText("Fetched the latest branches.").waitFor();
  await search.fill("colleague");
  await row("origin/from-a-colleague").waitFor();

  // Update Project gets the commits of the tracked branch.
  git("reset", "--quiet", "--hard", "HEAD~1");
  await press("Escape");
  await gone();
  await on("fix-the-search").click();
  // Opening the menu notices what a terminal did.
  await on("fix-the-search").getByLabel("1 behind").waitFor();
  await row("Update Project").click();
  await menu.getByText("Up to date with origin/fix-the-search.").waitFor();
  assert.equal(git("rev-parse", "HEAD"), git("rev-parse", "feat/tags"));

  // Rename and delete. Unmerged commits need a second yes.
  await search.fill("improve");
  await row("ux/improvements").click();
  await item("Rename…").click();
  await menu.getByLabel("New name").fill("ux/better");
  await press("Enter");
  await search.fill("better");
  await row("ux/better").click();
  await item("Delete…").click();
  await capture("delete");
  await press("Enter");
  await menu.getByRole("alert").getByText("commits that are not merged").waitFor();
  assert(git("rev-parse", "ux/better"));
  await press("Enter");
  await search.waitFor();
  assert(git("rev-parse", "ux/better"), "Enter on the warning keeps the branch");
  await search.fill("better");
  await row("ux/better").click();
  await item("Delete…").click();
  await press("Enter");
  await menu.getByRole("button", { name: "Delete Anyway" }).click();
  await search.waitFor();
  assert.equal(git("branch", "--list", "ux/better"), "");

  // This tag has no src/tags.ts, so the open tab closes.
  await press("Escape");
  await gone();
  await press("Control+p");
  await page.keyboard.type("tags.ts");
  await page
    .getByRole("option", { name: /tags\.ts/ })
    .first()
    .waitFor();
  await press("Enter");
  const tab = page.locator(".tab").getByText("tags.ts", { exact: true });
  await tab.waitFor();
  await on("fix-the-search").click();
  await row("Checkout Tag or Revision…").click();
  await menu.getByLabel("Tag, branch or commit").fill("v1.0.0");
  await capture("revision");
  await press("Enter");
  await on("Detached HEAD").waitFor();
  await tab.waitFor({ state: "detached" });
  assert.equal(await page.getByText("ENOENT", { exact: false }).count(), 0);

  // A remote branch gets a local one that tracks it.
  await on("Detached HEAD").click();
  await search.fill("remote-only");
  await row("origin/feat/remote-only").click();
  await item("Checkout").click();
  await on("feat/remote-only").waitFor();
  assert.equal(git("rev-parse", "--abbrev-ref", "@{upstream}"), "origin/feat/remote-only");
  await gone();

  await on("feat/remote-only").click();
  await row("New Worktree…").click();
  await page.getByRole("dialog").getByText("New Worktree", { exact: true }).waitFor();
  await press("Escape");
  await press("Escape");

  // The menu fits a small window.
  await page.setViewportSize({ width: 480, height: 560 });
  await on("feat/remote-only").click();
  await row("feat/tags").click();
  await capture("narrow");
  for (const surface of [menu, page.getByRole("menu")]) {
    const box = (await surface.boundingBox())!;
    assert(box.x >= 0 && box.y >= 0 && box.x + box.width <= 480 && box.y + box.height <= 560);
  }
  await press("Escape");
  await press("Escape");
  await gone();
  await page.emulateMedia({ colorScheme: "light" });
  await page.setViewportSize({ width: 1400, height: 800 });
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await on("feat/remote-only").click();
  await row("feat/tags").click();
  await capture("light");
  assert.deepEqual(failures, []);
  console.log(
    "Branch menu passed: tree, favorites, checkout, create, merge, push, fetch, update, delete.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true });
}
