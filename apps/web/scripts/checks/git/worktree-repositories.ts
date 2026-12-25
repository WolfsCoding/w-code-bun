// Run after build:web. A new thread takes the other repositories of its project along into its
// worktree. Then the worktree is removed and brought back. No provider is contacted. Pass a folder
// for screenshots.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import type { WorktreeLoss } from "@w-code/contracts/worktree";
import { tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const root = await realpath(project.root);
const git = (path: string, ...args: string[]) => project.git("-C", path, ...args);
for (const path of ["api", "packages/core", "web"]) {
  const home = join(root, path);
  await mkdir(home, { recursive: true });
  git(home, "init", "-q", "-b", "main");
  await Bun.write(join(home, "index.ts"), `export const name = "${path}";\n`);
  git(home, "add", ".");
  git(home, "commit", "-qm", "Start");
}

const ran = Promise.withResolvers<RunInput>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    await Bun.write(join(input.cwd, "api/index.ts"), 'export const name = "orbit";\n');
    emit({ type: "text", value: "Done." });
    ran.resolve(input);
  },
  generate: async () => {
    throw Error("No text");
  },
});
async function api<T>(name: string, ...args: unknown[]): Promise<T> {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json() as Promise<T>;
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 } });
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const context = page.locator(".chat-context");
  const others = context.getByRole("button", { name: /^Other repositories: / });
  const labelled = (name: string) =>
    context.getByRole("button", { name: "Other repositories: " + name, exact: true }).waitFor();
  const picker = page.getByRole("dialog", { name: "Repositories in the new worktree" });
  async function blank() {
    await page.keyboard.press("Control+n");
    await context.getByRole("button", { name: /^Workspace: / }).click();
    await page.getByRole("menuitemradio", { name: "New worktree" }).click();
  }

  // Every repository comes along unless the user leaves one out.
  await page.goto(host.url);
  await composer.waitFor();
  await blank();
  await labelled("All repositories");
  await others.click();
  await picker.getByLabel("web").uncheck();
  await labelled("2 repositories");
  await shot("picker");
  await picker.getByRole("button", { name: "Select none" }).click();
  await labelled("No other repositories");
  await picker.getByRole("button", { name: "Select all" }).click();
  await picker.getByLabel("web").uncheck();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });
  await composer.fill("Rename the package");
  await composer.press("Enter");
  const { cwd } = await ran.promise;
  await page.locator(".answer", { hasText: "Done." }).waitFor();
  const branch = git(cwd, "branch", "--show-current");
  for (const path of ["api", "packages/core"])
    assert.equal(git(join(cwd, path), "branch", "--show-current"), branch);
  assert.ok(!existsSync(join(cwd, "web")));
  assert.equal(git(join(root, "api"), "status", "--short"), "");

  // Source Control shows them like the ones in the project's own folder.
  await tip(page, "Source Control").first().click();
  await page
    .getByRole("combobox", { name: "Repository" })
    .or(page.getByLabel("Repository"))
    .first()
    .click();
  await page.getByRole("option", { name: `api · ${branch} · 1 change` }).click();
  await page.getByText("index.ts").first().waitFor();
  await shot("changes");

  // Removing names the edit. Without it the worktree goes, and restoring brings all of it back.
  const loss = () => api<WorktreeLoss>("worktreeLoss", root, cwd);
  assert.deepEqual((await loss()).repositories, [{ path: "api", note: "files no commit has" }]);
  git(join(cwd, "api"), "commit", "-qam", "Rename");
  const { fingerprint, repositories, untracked } = await loss();
  assert.deepEqual([repositories, untracked], [[], []]);
  await api("removeWorktree", root, cwd, { fingerprint });
  assert.ok(!existsSync(cwd));
  assert.equal(git(join(root, "api"), "log", "-1", "--format=%s", branch), "Rename");
  await api("restoreWorktree", root, cwd);
  assert.match(await Bun.file(join(cwd, "api/index.ts")).text(), /orbit/);
  assert.ok(existsSync(join(cwd, "packages/core/index.ts")));
  assert.ok(!existsSync(join(cwd, "web")));

  await blank();
  await context.getByRole("button", { name: "Start from main", exact: true }).waitFor();
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 520, height: 800 });
  await others.click();
  await picker.waitFor();
  await shot("picker-light-narrow");
  assert.deepEqual(errors, []);
  console.log("Verified a worktree thread across repositories, its changes, removal and return.");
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
