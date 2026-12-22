import { chromium } from "playwright";
import { mkdir, rm, unlink } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "./fixture";
import { tip } from "./ui";
import { startHost } from "../packages/host";
import { generateTextWith } from "../packages/agents/textGeneration";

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
const fake = resolve("packages/agents/fixtures/fake-cli.ts");
const host = startHost({
  ...project,
  assets: resolve("dist"),
  generate: (request) => generateTextWith(request, [process.execPath, fake, request.provider, "text"]),
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  const failures: string[] = [];
  page.on("pageerror", (e) => {
    if (e.message !== "Canceled") failures.push(e.message);
  });
  page.setDefaultTimeout(5000);
  const title = (name: string) => tip(page, name);
  const group = (name: string) => page.locator("section").and(page.getByLabel(name, { exact: true }));
  const index = group("Staged Changes"),
    work = group("Changes");
  const file = (path: string) => page.getByRole("button", { name: "Show Changes " + path, exact: true });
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
  await work.waitFor();
  await page.mouse.move(900, 600);
  assert.equal(await work.locator(".changes-file").count(), 2);
  assert.equal((await work.locator(".changes-file").first().boundingBox())?.height, 30);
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
  await index.waitFor();
  await work.waitFor();
  assert.equal(await index.locator(".changes-count").textContent(), "3");
  assert.equal(await work.locator(".changes-count").textContent(), "4");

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
  await work.locator(".changes-group").click();
  assert.equal(await work.locator(".changes-file").count(), 0);
  await work.locator(".changes-group").click();
  await work.locator(".changes-file").last().hover();
  await capture("changes");
  await index.locator(file("src/search.ts")).click();
  const diff = page.locator(".changes-preview");
  await diff.getByText("function matches", { exact: false }).first().waitFor();
  assert(!(await diff.innerText()).includes("query.trim()"));
  await title("Split diff view").click();
  await capture("staged-split");
  await work.locator(file("src/search.ts")).click();
  await diff.getByText("query.trim()", { exact: false }).waitFor();
  // Staged-only code can now appear as unchanged context in either layout.
  const matches = diff.locator(".patch-line").filter({ hasText: "function matches(" });
  assert.deepEqual(
    await matches.evaluateAll((rows) => rows.map((row) => row.getAttribute("data-sign"))),
    [" ", " "],
  );
  await title("Stacked diff view").click();
  await capture("working-tree");
  await work.locator(".changes-group").hover();
  await work.getByLabel("View All Changes").click();
  await diff.getByText("export const searchLimit", { exact: false }).waitFor();
  assert.equal(await diff.locator("article").count(), 4);
  await capture("review-all");
  await title("Close diff").click();
  await work.locator(file("src/search.ts")).hover();
  await work.getByLabel("Stage src/search.ts", { exact: true }).click();
  await work.locator(file("src/search.ts")).waitFor({ state: "detached" });
  assert.equal(git("show", ":src/search.ts"), source);
  await index.locator(file("src/search.ts")).hover();
  await index.getByLabel("Unstage src/search.ts", { exact: true }).click();
  await index.locator(file("src/search.ts")).waitFor({ state: "detached" });
  assert.equal(await Bun.file(join(root, "src/search.ts")).text(), source);
  await title("Git Actions").click();
  await page.getByText("Stage Selected Files", { exact: true }).click();
  await page.getByLabel("README.md", { exact: true }).check();
  await page.getByText("Stage (1)", { exact: true }).click();
  await index.locator(file("README.md")).waitFor();
  await index.locator(".changes-group").hover();
  await title("Unstage All Changes").click();
  await index.waitFor({ state: "detached" });
  assert.equal(git("diff", "--cached"), "");
  await work.locator(".changes-group").hover();
  await title("Stage All Changes").click();
  await work.waitFor({ state: "detached" });
  await title("Commit Settings").click();
  await page.getByLabel("Sign off commit").check();
  await page.keyboard.press("Escape");
  await message.press("Control+Enter");
  await page.getByText("No changes.", { exact: true }).waitFor();
  assert.equal(git("status", "--short"), "");
  assert(git("log", "-1", "--format=%B").includes("Signed-off-by: Example"));
  assert.equal(await message.inputValue(), "");
  await write("src/search.ts", source + "// external\n");
  await page.locator(".changes").getByLabel("Refresh").click();
  await work.locator(file("src/search.ts")).waitFor();
  await write("src/search.ts", source + "// external edit after refresh\n");
  await work.locator(file("src/search.ts")).hover();
  await work.getByLabel("Stage src/search.ts", { exact: true }).click();
  await page.getByText("Git status changed.", { exact: false }).click();
  assert.equal(git("diff", "--cached"), "");
  await page.locator(".we-input").first().click();
  await page.keyboard.press("Control+Home");
  await page.keyboard.type("// unsaved");
  await page.locator(".dot").waitFor();
  await work.locator(file("src/search.ts")).hover();
  await work.getByLabel("Stage src/search.ts", { exact: true }).click();
  await page.getByText("Save unsaved edits", { exact: false }).waitFor();
  assert.equal(git("diff", "--cached"), "");
  await work.locator(file("src/search.ts")).click();
  await diff.getByText("Unsaved editor changes", { exact: false }).waitFor();
  await diff.getByLabel("Open File").click();
  await diff.waitFor({ state: "detached" });
  await page.locator(".dot").waitFor();
  assert.deepEqual(failures, []);
  console.log(
    "Changes UI passed: groups, scoped previews, selection, index updates, commit, refresh, dirty buffers.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(profile, { recursive: true, force: true });
}
