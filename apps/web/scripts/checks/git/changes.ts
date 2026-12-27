import { chromium } from "playwright";
import { mkdir, rm, unlink } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { dismiss, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { withCleanup } from "../cleanup";
import { generateTextWith } from "@w-code/agents/textGeneration";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Pass a directory to record the disposable Orbit checkout.
const project = await fixture();
const { root, profile } = project;
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString();
}
const write = (path: string, content: string) => Bun.write(join(root, path), content);
const source = await Bun.file(join(root, "src/search.ts")).text();
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
await withCleanup(async (defer) => {
  defer(() => rm(profile, { recursive: true, force: true }));
  const host = startHost({
    ...project,
    assets: repoPath("dist"),
    generate: (request) => generateTextWith(request, [process.execPath, fake, request.provider, "text"]),
  });
  defer(() => host.close());
  const browser = await chromium.launch();
  defer(() => browser.close());
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") failures.push(e.message);
  });
  page.setDefaultTimeout(5000);
  const title = (name: string) => tip(page, name);
  const group = (name: string) => page.locator("section").and(page.getByLabel(name, { exact: true }));
  const tracked = group("Changes"),
    unversioned = group("Unversioned Files");
  const file = (path: string) => page.getByRole("button", { name: "Show Changes " + path, exact: true });
  const box = (name: string) => page.getByRole("checkbox", { name: "Stage " + name, exact: true });
  const state = (name: string) =>
    box(name).evaluate((el: HTMLInputElement) => (el.indeterminate ? "partly" : el.checked));
  const idle = () => page.locator('.changes:not([aria-busy="true"])').waitFor();
  const message = page.getByLabel("Commit Message", { exact: true });
  const capture = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(200);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await title("Source Control").click();
  await unversioned.waitFor();
  await page.mouse.move(900, 600);
  assert.equal(await tracked.count(), 0);
  assert.equal(await unversioned.locator(".changes-file").count(), 2);
  assert.equal((await unversioned.locator(".changes-file").first().boundingBox())?.height, 30);
  await capture("matched");
  await title("Maximize Panel").click();
  assert((await page.locator(".changes").boundingBox())!.width > 1300);
  await title("Restore Panel").click();
  git("switch", "-c", "feature/project-search");
  await write("README.md", "# Orbit\n");
  await write(
    "src/search.ts",
    source
      .replace("query.trim().toLowerCase()", "query")
      .replace("matches(project, term)", "project.name.includes(term)")
      .split("\n\n\n")[0] + "\n",
  );
  await write("src/legacy.ts", "export const searchLimit = 5;\n");
  await write("src/project.ts", "export interface Project { name: string }\n");
  git("add", ".");
  git("commit", "-m", "Initial search");
  const staged = source.replace("query.trim().toLowerCase()", "query.toLowerCase()");
  await write("src/search.ts", staged);
  await write("src/project.ts", "export interface Project { name: string; tags: string[] }\n");
  await write("src/tags.ts", "export type Tag = string;\n");
  git("add", ".");
  await write("src/search.ts", source);
  await unlink(join(root, "src/legacy.ts"));
  await write("README.md", "# Orbit\n\nSearch by project name or tag.\n");
  await write("tests/search.test.ts", "import { test, expect } from 'bun:test';\n");
  await page.locator(".changes").getByLabel("Refresh").click();
  await tracked.waitFor();
  assert.equal(await tracked.locator(".changes-count").textContent(), "4 files");
  assert.equal(await unversioned.locator(".changes-count").textContent(), "2 files");
  assert.deepEqual(
    await Promise.all(
      [
        "all Changes",
        "README.md",
        "src/legacy.ts",
        "src/project.ts",
        "src/search.ts",
        "all Unversioned Files",
        "src/tags.ts",
        "tests/search.test.ts",
      ].map(state),
    ),
    ["partly", false, false, true, "partly", "partly", true, false],
  );

  await title("Generate commit message").click();
  await page.waitForFunction(
    (field) => (field as HTMLTextAreaElement).value !== "",
    await message.elementHandle(),
  );
  assert.equal(await message.inputValue(), "Ignore case in project search\n\n- Trim the query first");
  await message.fill("Match project names and tags without case sensitivity");
  await title("Commit Actions").click();
  await page.getByText("Review Staged Changes", { exact: true }).click();
  assert.equal(await page.locator(".changes-preview article").count(), 3);
  await title("Close diff").click();
  await tracked.locator(".changes-group").click();
  assert.equal(await tracked.locator(".changes-file").count(), 0);
  assert.equal(await unversioned.locator(".changes-file").count(), 2);
  await tracked.getByRole("button", { name: "Toggle Changes", exact: true }).click();
  await file("src/search.ts").hover();
  await capture("changes");
  await page.getByRole("button", { name: "Show Staged Part src/search.ts", exact: true }).click();
  const diff = page.locator(".changes-preview");
  await diff.getByText("function matches", { exact: false }).first().waitFor();
  assert(!(await diff.innerText()).includes("query.trim()"));
  await title("Split diff view").click();
  await capture("staged-split");
  await file("src/search.ts").click();
  await diff.getByText("query.trim()", { exact: false }).waitFor();
  // Staged-only code can now appear as unchanged context in either layout.
  const matches = diff.locator(".patch-line").filter({ hasText: "function matches(" });
  assert.deepEqual(
    await matches.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-sign"))),
    [" ", " "],
  );
  await title("Stacked diff view").click();
  await capture("working-tree");
  await title("Git Actions").click();
  await page.getByText("Review Unstaged Changes", { exact: true }).click();
  await title("Expand all files").click();
  await diff.getByText("export const searchLimit", { exact: false }).waitFor();
  assert.equal(await diff.locator("article").count(), 4);
  await capture("review-all");

  // Checking a partly staged file stages the rest, and its open diff moves along.
  await file("src/search.ts").click();
  await diff.getByText("query.trim()", { exact: false }).waitFor();
  await box("src/search.ts").click();
  await diff.getByRole("button", { name: "Unstage Hunk" }).first().waitFor();
  await idle();
  assert.equal(git("show", ":src/search.ts"), source);
  assert.equal(await state("src/search.ts"), true);
  await box("src/search.ts").click();
  await diff.getByRole("button", { name: "Stage Hunk", exact: true }).first().waitFor();
  await idle();
  assert.equal(await state("src/search.ts"), false);
  assert.equal(await Bun.file(join(root, "src/search.ts")).text(), source);
  await title("Close diff").click();

  // Boxes clicked in one go all count, although Git is still busy with the first.
  await page.evaluate(
    (names) => {
      for (const name of names)
        document.querySelector<HTMLInputElement>(`.changes-file [aria-label="Stage ${name}"]`)!.click();
    },
    ["README.md", "src/project.ts", "tests/search.test.ts"],
  );
  assert.equal(await state("README.md"), true);
  await page.waitForFunction(() => !document.querySelector('.changes[aria-busy="true"]'));
  await tracked.waitFor();
  await page.locator('.changes-file [aria-label="Stage src/project.ts"]:not(:checked)').waitFor();
  const cached = () => git("diff", "--cached", "--name-only").trim().split("\n");
  await idle();
  assert.deepEqual(cached(), ["README.md", "src/tags.ts", "tests/search.test.ts"]);
  // A new file keeps its row when it is checked.
  assert.equal(await unversioned.locator(".changes-file").count(), 2);
  assert.equal(await state("all Unversioned Files"), true);

  // A group's box covers its own files only.
  await box("all Changes").click();
  await page.locator('[aria-label="Stage all Changes"]:checked').waitFor();
  await idle();
  assert.equal(cached().length, 6);
  await box("all Unversioned Files").click();
  await idle();
  assert.deepEqual(cached(), ["README.md", "src/legacy.ts", "src/project.ts", "src/search.ts"]);
  await capture("group");
  await box("all Unversioned Files").click();
  await idle();
  assert.equal(git("diff", "--name-only"), "");
  await title("Commit Settings").click();
  await page.getByLabel("Sign off commit", { exact: true }).check();
  await page.keyboard.press("Escape");
  await message.press("Control+Enter");
  await page.getByText("No changes.", { exact: true }).waitFor();
  assert.equal(git("status", "--short"), "");
  assert(git("log", "-1", "--format=%B").includes("Signed-off-by: Example"));
  assert.equal(await message.inputValue(), "");
  await write("src/search.ts", source + "// external\n");
  await page.locator(".changes").getByLabel("Refresh").click();
  await file("src/search.ts").waitFor();
  await write("src/search.ts", source + "// external edit after refresh\n");
  await box("src/search.ts").click();
  await dismiss(page, "Git status changed.");
  await idle();
  assert.equal(await state("src/search.ts"), false);
  assert.equal(git("diff", "--cached"), "");
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.locator(".dot").waitFor();
  await box("src/search.ts").click();
  await dismiss(page, "Save unsaved edits");
  assert.equal(await state("src/search.ts"), false);
  assert.equal(git("diff", "--cached"), "");
  await file("src/search.ts").click();
  await diff.getByText("Unsaved editor changes", { exact: false }).waitFor();
  await diff.getByLabel("Open File").click();
  await diff.waitFor({ state: "detached" });
  await page.locator(".dot").waitFor();
  // One click shows a file's changes. Two open the file.
  await write(".github/notes.md", "# Notes\n");
  await page.locator(".changes").getByLabel("Refresh").click();
  await file(".github/notes.md").click();
  await diff.waitFor();
  await file(".github/notes.md").dblclick();
  await diff.waitFor({ state: "detached" });
  await page.locator(".tab.active").getByText("notes.md", { exact: true }).waitFor();
  await capture("opened");
  assert.deepEqual(failures, []);
  console.log(
    "Changes UI passed: groups, checkboxes, scoped previews, index updates, commit, refresh, dirty buffers.",
  );
});
