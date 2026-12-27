import { chromium } from "playwright";
import { Database } from "bun:sqlite";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { createThread } from "../../../src/app/state";
import { groupPath } from "../../../src/explorer/arrange";
import { fixture } from "@w-code/testing/fixture";
import { dismiss } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { repoPath } from "@w-code/testing/repo";

// Nested files and file groups in the Explorer, in two projects. Run after build:web. Pass a
// folder to keep screenshots.
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await fixture();
const second = join(project.profile, "atlas");
for (const [root, names] of [
  [
    project.root,
    ["package.json", "bun.lock", "tsconfig.json", "tsconfig.build.json", ".gitignore", "README.md"],
  ],
  [project.root, ["src/app.ts", "src/app.js", "src/app.js.map", "Config/orbit.json"]],
  [second, ["package.json", "yarn.lock", "tsconfig.json", "main.rs"]],
] as const)
  for (const name of names) await Bun.write(join(root, name), "");
for (const args of [
  ["init", "-q", "-b", "main"],
  ["add", "."],
])
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: project.root }).exitCode, 0);
{
  using db = new Database(project.database);
  const { project: _, ...thread } = createThread("codex", { project: "" });
  const threads = [{ ...thread, title: "Draw the map", updated: 1 }];
  const state = { threads, current: thread.id, installed: [], theme: "midnight", fontSize: 13 };
  db.run("INSERT INTO projects VALUES (?,?)", [
    await realpath(second),
    JSON.stringify({ ...state, wordWrap: false }),
  ]);
}
await withCleanup(async (defer) => {
  defer(() => rm(project.profile, { recursive: true, force: true, maxRetries: 3 }));
  const host = startHost({ ...project, assets: repoPath("dist") });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const errors: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") errors.push(e.message);
  });
  page.setDefaultTimeout(4000);
  const tree = page.locator(".explorer:visible");
  const row = (path: string) => tree.locator(`[data-item-path="${path}"]`).first();
  const gone = (path: string) => row(path).waitFor({ state: "hidden" });
  const arrow = (path: string) => row(path).locator("[data-icon-name='file-tree-icon-chevron']").click();
  const item = (name: string) => page.getByRole("menuitem", { name, exact: true });
  const preview = (name: string) => page.locator(".tab[data-preview]").getByText(name, { exact: true });
  const field = page.getByLabel("Group name");
  const config = groupPath("", "Config");
  const setup = groupPath("", "Setup");
  async function pick(path: string, name: string) {
    await row(path).click({ button: "right" });
    await item(name).click();
  }
  async function capture(name: string) {
    if (!shots) return;
    await page.mouse.move(840, 500);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shots, name + ".png") });
  }
  defer(async (failed) => {
    if (!failed) return;
    console.error(errors, await tree.innerText({ timeout: 500 }).catch(() => "No tree"));
    await capture("failure");
  });
  await page.goto(host.url);
  await page.locator(".we-source").getByText("searchProjects", { exact: true }).first().waitFor();
  await page.keyboard.press("Control+Shift+E");

  // The folder of the open file unfolds first, which moves the rows below it.
  await row("src/project.ts").waitFor();

  // The row of a nesting file opens the file and its arrow shows what is nested.
  await row("package.json/").waitFor();
  assert.equal(await row("package.json/bun.lock").count(), 0);
  await capture("nested-closed");
  await row("package.json/").click();
  await preview("package.json").waitFor();
  assert.equal(await row("package.json/").getAttribute("aria-expanded"), "false");
  await arrow("package.json/");
  await row("package.json/bun.lock").waitFor();
  await row("package.json/bun.lock").click();
  await preview("bun.lock").waitFor();
  await arrow("package.json/");
  await gone("package.json/bun.lock");
  await row("package.json/").focus();
  await page.keyboard.press("ArrowRight");
  await row("package.json/bun.lock").waitFor();
  await arrow("src/app.ts/");
  await row("src/app.ts/app.js.map").waitFor();
  await capture("nested");

  // Actions on a nested file reach the file on disk.
  await row("src/app.ts/app.js.map").focus();
  await page.keyboard.press("Delete");
  await page.getByText(/permanently delete src\/app\.js\.map/).waitFor();
  await page.getByRole("button", { name: "Delete", exact: true }).click();
  await gone("src/app.ts/app.js.map");
  assert.equal(await Bun.file(join(project.root, "src/app.js.map")).exists(), false);
  assert(await Bun.file(join(project.root, "src/app.ts")).exists());

  // Several selected files go into one group, with what is nested under them.
  await row("tsconfig.json/").click();
  await row("package.json/").click({ modifiers: ["Control"] });
  await row("package.json/").click({ button: "right" });
  await capture("menu");
  await item("New group from 2 files").click();
  await field.fill("a/b");
  await field.press("Enter");
  await dismiss(page, "without a slash");
  await pick("package.json/", "New group from 2 files");
  await field.fill("Config");
  await capture("new-group");
  await field.press("Enter");
  await row(config + "package.json/").waitFor();
  await row(config + "tsconfig.json/").waitFor();
  assert.equal(await row("package.json/").count(), 0);
  await tree.locator(`[data-item-path="${config}package.json/"][tabindex="0"]`).waitFor();
  // A folder of the same name is another row.
  await row("Config/").waitFor();
  await pick(".gitignore", "Move to group Config");
  await row(config + ".gitignore").waitFor();
  await capture("grouped");

  // Opening a file from elsewhere shows it in its group.
  await arrow(config);
  await gone(config + ".gitignore");
  await page.keyboard.press("Control+p");
  await page.keyboard.type("tsconfig.build");
  await page.getByRole("option").getByText("tsconfig.build.json").first().waitFor();
  await page.keyboard.press("Enter");
  await tree
    .locator(`[data-item-path="${config}tsconfig.json/tsconfig.build.json"][aria-selected="true"]`)
    .first()
    .waitFor();

  await row(config).focus();
  await page.keyboard.press("Delete");
  assert.equal(await page.locator("dialog[open]").count(), 0);
  await page.keyboard.press("F2");
  await field.fill("Setup");
  await field.press("Enter");
  await row(setup + "package.json/").waitFor();

  // A group sits among the files by its name, and has the icon of a file with that name.
  const top = async (path: string) => (await row(path).boundingBox())!.y;
  const icon = (path: string) => row(path).getAttribute("data-file-icon");
  assert((await top("README.md")) < (await top(setup)));
  const named = groupPath("", "a.ts");
  await row(setup).focus();
  await page.keyboard.press("F2");
  await field.fill("a.ts");
  await field.press("Enter");
  await row(named).waitFor();
  assert((await top("src/")) < (await top(named)));
  assert((await top(named)) < (await top("README.md")));
  assert.equal(await icon(named), await icon("src/app.ts/"));
  await capture("file-icon");
  await row(named).focus();
  await page.keyboard.press("F2");
  await field.fill("Setup");
  await field.press("Enter");
  await row(setup).waitFor();
  assert.notEqual(await icon(setup), await icon("src/app.ts/"));

  await pick(setup + ".gitignore", "Remove from group");
  await row(".gitignore").waitFor();

  // Another project has the same group, with the files it has.
  const kept = page.waitForResponse(
    (response) => response.url().endsWith("/api/persist") && response.ok(),
  );
  await page.getByRole("button", { name: "Draw the map", exact: true }).click();
  if (!(await tree.count())) await page.keyboard.press("Control+Shift+E");
  await row("main.rs").waitFor();
  await arrow(setup);
  await arrow(setup + "package.json/");
  await row(setup + "package.json/yarn.lock").waitFor();
  await row(setup + "tsconfig.json").waitFor();
  await capture("other-project");
  await kept;

  await page.reload();
  await page.getByRole("button", { name: "Draw the map", exact: true }).waitFor();
  await page.keyboard.press("Control+Shift+E");
  await row(setup + "package.json/yarn.lock").waitFor();
  await pick(setup, "Ungroup");
  await row("package.json/").waitFor();
  assert.equal(await row(setup).count(), 0);

  // Without nesting every file is a row of its own.
  await page.keyboard.press("Control+,");
  await page.locator(".pref-nav").getByRole("button", {name: "Tools", exact: true}).click();
  await page.getByRole("switch", { name: "File nesting" }).scrollIntoViewIfNeeded();
  const patterns = page.getByRole("table", { name: "Nesting patterns" });
  const files = (name: string) => patterns.getByLabel("Files nested under " + name, { exact: true });
  const parents = () =>
    patterns
      .getByLabel("Parent file", { exact: true })
      .evaluateAll((inputs) => inputs.map((input) => (input as HTMLInputElement).value));
  const savesSetting = () =>
    page.waitForResponse((response) => response.url().endsWith("/api/preferences") && response.ok());
  assert.equal(await files("tsconfig.json").inputValue(), "tsconfig.*.json");
  await capture("settings");

  // An empty cell is not saved, and Escape brings its files back.
  await files("tsconfig.json").fill(" , ");
  await files("tsconfig.json").press("Enter");
  await patterns.getByText("Enter at least one file.").waitFor();
  await capture("settings-problem");
  await files("tsconfig.json").press("Escape");
  assert.equal(await files("tsconfig.json").inputValue(), "tsconfig.*.json");

  // A new row nests files in the Explorer until it is removed.
  await patterns.getByRole("button", { name: "Add pattern" }).click();
  await page.keyboard.type("main.rs");
  await page.keyboard.press("Tab");
  await page.keyboard.type("tsconfig.json,LICENSE");
  await capture("settings-new");
  let saved = savesSetting();
  await page.keyboard.press("Enter");
  await saved;
  assert.equal(await files("main.rs").inputValue(), "tsconfig.json, LICENSE");
  const defaults = ["*.ts", "*.js", "*.jsx", "*.tsx", "tsconfig.json", "package.json"];
  assert.deepEqual(await parents(), [...defaults, "main.rs"]);
  await page.keyboard.press("Escape");
  await row("main.rs/").waitFor();
  assert.equal(await row("tsconfig.json").count(), 0);
  await page.keyboard.press("Control+,");
  await page.locator(".pref-nav").getByRole("button", {name: "Tools", exact: true}).click();
  saved = savesSetting();
  await patterns.getByRole("button", { name: "Remove main.rs" }).click();
  await saved;
  assert.deepEqual(await parents(), defaults);
  assert.equal(await page.getByRole("button", { name: "Reset Nesting patterns" }).count(), 0);
  await page.getByRole("switch", { name: "File nesting" }).click();
  await page.getByLabel("Nesting patterns").waitFor({ state: "hidden" });
  await page.keyboard.press("Escape");
  await row("yarn.lock").waitFor();
  await row("package.json").waitFor();
  await capture("flat");
  assert.deepEqual(errors, []);
  console.log("File nesting and groups passed");
});
