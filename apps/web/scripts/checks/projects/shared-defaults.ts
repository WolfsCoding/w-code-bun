// Run after build:web. What a repository suggests in its w.json besides actions: an icon, where new
// threads start, submodules and a sparse checkout. The user's own settings go first. No provider is
// contacted. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { choose } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { root, git } = project;
await Bun.write(join(root, "assets/intro.txt"), "A large file\n");
await Bun.write(join(root, ".github/sparse"), "/*\n!/assets/\n");
await Bun.write(
  join(root, "brand/orbit.svg"),
  `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 16 16"><circle cx="8" cy="8" r="7" fill="#e5484d"/></svg>`,
);
await Bun.write(
  join(root, "w.json"),
  JSON.stringify({
    iconPath: "brand/orbit.svg",
    defaultThreadEnvMode: "worktree",
    worktreeSubmodules: "top-level",
    worktreeSparsePatternsPath: ".github/sparse",
  }),
);
git("add", ".");
git("commit", "-m", "Share settings");

const ran = Promise.withResolvers<RunInput>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    emit({ type: "text", value: "Done." });
    ran.resolve(input);
  },
  generate: async () => {
    throw Error("No text");
  },
});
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
  const place = (name: string) =>
    page.locator(".chat-context").getByRole("button", { name: "Workspace: " + name, exact: true });
  const settings = page.getByRole("dialog", { name: "Settings" });
  const inherited = settings.getByText("The project’s w.json sets this.");
  async function open(name: string) {
    if (!(await settings.isVisible())) await page.keyboard.press("Control+,");
    await settings.getByRole("button", { name, exact: true }).first().click();
  }
  const close = () => settings.getByRole("button", { name: "Close", exact: true }).click();

  await page.goto(host.url);
  await composer.waitFor();
  await page.locator('.pj-icon[data-kind="image"] img').first().waitFor();

  // A new thread starts in a worktree, which leaves out what the patterns name.
  await page.keyboard.press("Control+n");
  await place("New worktree").waitFor();
  await shot("new-thread");
  await composer.fill("Tidy the search");
  await composer.press("Enter");
  const { cwd } = await ran.promise;
  assert.ok(existsSync(join(cwd, "src/search.ts")));
  assert.ok(!existsSync(join(cwd, "assets")));
  assert.ok(existsSync(join(root, "assets/intro.txt")));
  await page.locator(".answer", { hasText: "Done." }).waitFor();

  // Settings say where a value comes from, and the user's own choice replaces it.
  await open("Threads");
  assert.equal(await inherited.count(), 0);
  await choose(settings.getByLabel("Project scope"), root);
  const start = settings.locator("#pref-threadStart");
  await start.getByText("The project’s w.json sets this.").waitFor();
  await shot("inherited");
  await choose(
    start.getByRole("combobox").or(start.locator(".pref-control button")).first(),
    "checkout",
  );
  await inherited.waitFor({ state: "detached" });
  await close();
  await page.getByText("Improve project search").first().click();
  await page.keyboard.press("Control+n");
  await place("Current checkout").waitFor();
  await open("Threads");
  await choose(settings.getByLabel("Project scope"), root);
  await start.getByRole("button", { name: /^Reset / }).click();
  await start.getByText("The project’s w.json sets this.").waitFor();

  await open("Projects");
  // The marker lists every place the value can come from, and the one it does come from.
  const workspace = settings.locator("#pref-project-workspace");
  await workspace
    .getByLabel("Inherited from the repository’s w.json. Show where this value comes from")
    .click();
  const chain = page.getByRole("dialog", { name: "Where Workspace comes from" });
  assert.deepEqual(await chain.getByRole("listitem").allInnerTexts(), [
    "Project\nInherits",
    "Environment\nInherits",
    "w.json\nNew worktree",
    "Default\nCurrent checkout",
  ]);
  assert.match(await chain.locator("[aria-current]").innerText(), /^w\.json/);
  await shot("shared");
  await page.keyboard.press("Escape");
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await page.setViewportSize({ width: 620, height: 800 });
  await workspace.scrollIntoViewIfNeeded();
  await shot("shared-light-narrow");
  assert.deepEqual(errors, []);
  console.log("Verified the shared icon, thread start, submodules and sparse checkout.");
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
