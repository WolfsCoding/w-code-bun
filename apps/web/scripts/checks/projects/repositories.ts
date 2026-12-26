// Run after build:web. A project folder that is no repository itself but holds two of them:
// picking one, its diff, staging, comments, and leaving one out in w.json.
// No provider or remote is contacted. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { choose, tip } from "@w-code/testing/ui";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const { root } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !/^GIT_/i.test(key)));
const git = (cwd: string, ...args: string[]) => {
  const settings = ["user.name=Orbit", "user.email=orbit@example.invalid", "commit.gpgSign=false"];
  settings.push("core.hooksPath=/dev/null", "core.autocrlf=false");
  const options = settings.flatMap((item) => ["-c", item]);
  const result = Bun.spawnSync(["git", ...options, ...args], { cwd, env });
  if (result.exitCode) throw Error(result.stderr.toString());
  return result.stdout.toString().trim();
};
const api = join(root, "api");
const web = join(root, "packages", "web");
const away = join(project.profile, "away");
for (const [folder, name] of [
  [api, "server"],
  [web, "page"],
  [away, "far"],
]) {
  await mkdir(folder, { recursive: true });
  git(folder, "init", "-b", "main");
  await Bun.write(join(folder, name + ".ts"), `export const name = "${name}";\n`);
  git(folder, "add", ".");
  git(folder, "commit", "-m", "Add the " + name);
}
await Bun.write(join(api, "server.ts"), 'export const name = "api server";\n');
await Bun.write(join(web, "page.ts"), 'export const name = "start page";\n');
await Bun.write(join(away, "far.ts"), 'export const name = "nearer";\n');
await Bun.write(join(web, "menu.ts"), "export const menu = [];\n");

const host = startHost({ ...project, assets: repoPath("dist"), run: async () => {} });
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(7000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const rail = (name: string) => tip(page, name).first();
  const panel = page.locator(".panel-view:not([hidden])");
  const picker = panel.getByRole("combobox", { name: "Repository" });
  const crumbs = page.getByRole("navigation", { name: "Breadcrumbs" });
  const preview = page.getByRole("region", { name: "Changes preview" });

  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await rail("Source Control").click();

  // The first repository stands in for the plain folder.
  await panel.getByRole("button", { name: "Show Changes server.ts" }).waitFor();
  assert.match(await picker.innerText(), /api · main · 1 change/);
  await picker.click();
  await page.getByRole("option", { name: "packages/web · main · 2 changes" }).waitFor();
  await shot("picker");
  await page.keyboard.press("Escape");
  await choose(picker, web);

  // The diff reads, comments on and stages in that repository only.
  await panel.getByRole("button", { name: "Show Changes page.ts" }).click();
  await preview.getByText('"start page"').first().waitFor();
  assert.match(await crumbs.innerText(), /packages\s+web\s+page\.ts/);
  await shot("diff");
  await preview
    .locator(".patch-line", { hasText: "start page" })
    .locator('[data-number="1"]:not(.patch-sign)')
    .last()
    .click();
  await preview.getByRole("form", { name: "Comment on lines" }).getByRole("textbox").fill("Shorter?");
  await preview.getByRole("button", { name: "Add to Message", exact: true }).click();
  await panel.getByRole("checkbox", { name: "Stage page.ts" }).click();
  await panel.locator('.changes[aria-busy="false"]').waitFor();
  await panel.getByLabel("Commit message", { exact: false }).first().fill("Name the start page");
  await panel.getByRole("button", { name: "Commit", exact: true }).click();
  await panel.getByRole("button", { name: "Show Changes page.ts" }).waitFor({ state: "detached" });
  assert.equal(git(web, "log", "-1", "--format=%s"), "Name the start page");
  assert.equal(git(web, "status", "--porcelain"), "?? menu.ts");
  assert.equal(git(api, "status", "--porcelain"), "M server.ts");
  await page.waitForFunction(
    () => document.querySelector(".changes-repository")?.textContent?.includes("1 change"),
    undefined,
  );

  // A file opens under its path in the project.
  await choose(picker, api);
  await panel.getByRole("button", { name: "Show Changes server.ts" }).dblclick();
  await crumbs.getByText("api", { exact: true }).waitFor();
  await rail("Conversation").click();
  assert.deepEqual(await page.locator(".chat-file").allInnerTexts(), ["packages/web/page.ts:1"]);
  await shot("composer");

  // Left out in the project's own config file.
  await Bun.write(join(root, "w.json"), JSON.stringify({ ignoreRepositories: ["packages/web"] }));
  await rail("Source Control").click();
  await panel.getByLabel("Refresh").click();
  await picker.click();
  await page.getByRole("option", { name: /packages\/web/ }).waitFor({ state: "detached" });
  assert.equal(await page.getByRole("option").count(), 1);
  await page.keyboard.press("Escape");
  await rail("Settings").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.locator(".pj-pick", { hasText: "orbit" }).getByRole("button").first().click();
  const heading = (name: string) => settings.getByRole("heading", { name });
  await heading("api Git repository").scrollIntoViewIfNeeded();
  assert.equal(await heading("web Git repository").count(), 0);
  await shot("settings");

  // A repository from somewhere else joins, shows its changes, and leaves again.
  await settings.getByRole("button", { name: "Add folder" }).click();
  const adding = page.getByRole("dialog", { name: "Add folder" });
  const path = adding.getByLabel("Folder path");
  const add = adding.getByRole("button", { name: "Add folder" });
  await adding.getByRole("button", { name: "away", exact: true }).waitFor();
  await shot("add-folder");
  await path.fill("nowhere");
  assert.ok(await add.isDisabled());
  await path.fill(away.slice(0, -2));
  await adding.getByRole("button", { name: "away", exact: true }).click();
  await add.click();
  await adding.waitFor({ state: "detached" });
  await heading("away Git repository").waitFor();
  await shot("tracked");
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await panel.getByLabel("Refresh").click();
  await choose(picker, away);
  await panel.getByRole("button", { name: "Show Changes far.ts" }).click();
  await preview.getByText('"nearer"').first().waitFor();
  await shot("tracked-diff");
  await panel.getByRole("button", { name: "Show Changes far.ts" }).dblclick();
  await page.getByText("This file is outside the project’s folder").first().waitFor();
  await shot("tracked-file");
  await rail("Settings").click();
  await settings.getByRole("button", { name: "Projects", exact: true }).click();
  await settings.locator(".pj-pick", { hasText: "orbit" }).getByRole("button").first().click();
  await settings.getByRole("button", { name: "Remove away from the project" }).click();
  await heading("away Git repository").waitFor({ state: "detached" });
  assert.deepEqual(errors, []);
  console.log("Verified picking a repository, its diff, comments and commit, and ignoring one.");
} catch (error) {
  if (shots)
    await browser
      .contexts()[0]
      ?.pages()[0]
      ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
