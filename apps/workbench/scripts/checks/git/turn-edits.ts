// Shows one edit of a turn at a time in the diff pane, also while the turn still runs.
// Usage: bun apps/workbench/scripts/checks/git/turn-edits.ts [directory for screenshots]
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { codexPatches } from "@w-code/agents/stepPatches";
import { startHost } from "@w-code/host";
import { fixture } from "@w-code/testing/fixture";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
assert.equal(Bun.spawnSync(["git", "init", "-q"], { cwd: project.root }).exitCode, 0);
const file = join(project.root, "src/search.ts");
const before = await Bun.file(file).text();
const prompts: string[] = [];
const last = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    prompts.push(input.prompt);
    if (prompts.length > 1) return emit({ type: "text", value: "Explained." });
    const edit = (id: string, ...changes: { path: string; type: string; diff: string }[]) => {
      const files = changes.map(({ path, type, diff }) => ({ path, kind: { type }, diff }));
      emit({
        type: "tool",
        value: {
          id,
          name: "Edit",
          status: "completed",
          changes: changes.map(({ path, type }) => ({ path, kind: type })),
        },
      });
      emit({ type: "patches", value: { step: id, files: codexPatches(files) } });
    };
    await Bun.write(file, before.replace("limit = 10", "limit = 15"));
    const first = "@@ -12,1 +12,1 @@\n-  const { query, limit = 10 } = options;\n";
    edit("one", {
      path: file,
      type: "update",
      diff: first + "+  const { query, limit = 15 } = options;\n",
    });
    await last.promise;
    await Bun.write(file, before.replace("limit = 10", "limit = 20"));
    await Bun.write(join(project.root, "src/limits.ts"), "export const LIMIT = 20;\n");
    const second = "@@ -12,1 +12,1 @@\n-  const { query, limit = 15 } = options;\n";
    edit(
      "two",
      { path: file, type: "update", diff: second + "+  const { query, limit = 20 } = options;\n" },
      { path: "src/limits.ts", type: "add", diff: "export const LIMIT = 20;\n" },
    );
    edit(
      "three",
      { path: join(project.root, ".env"), type: "add", diff: "TOKEN=hidden-value\n" },
      { path: join(project.profile, "elsewhere.md"), type: "add", diff: "Notes\n" },
    );
    emit({ type: "text", value: "Raised the limit." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  const pane = page.getByRole("region", { name: "Turn history" });
  const preview = pane.getByRole("region", { name: "Changes preview" });
  const article = (path: string) => preview.getByRole("article", { name: path, exact: true });
  const edits = pane.getByLabel("Edits to show");
  const input = page.getByLabel("Message agent");
  const paths = () =>
    preview.locator("article").evaluateAll((all) => all.map((a) => a.getAttribute("data-path")));
  async function openHistory() {
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox").fill("Turn history");
    await page.keyboard.press("Enter");
    await pane.waitFor();
  }
  await page.goto(host.url);
  await input.fill("Raise the limit.");
  await page.locator('[data-tip="Send message"], [aria-label="Send message"]').first().click();

  // The files of the turn come at its end. A finished edit can be read before.
  await page.getByText("search.ts").last().waitFor();
  await openHistory();
  await preview.getByText("This turn is still running.").waitFor();
  await choose(edits, "one");
  await article("src/search.ts").getByText("limit = 15").waitFor();
  await preview.getByText("Edit 1 of 1").waitFor();
  await shot("running");
  last.resolve();
  await page.getByText("Raised the limit.", { exact: true }).waitFor();
  await preview.getByText("Edit 1 of 3").waitFor();

  // Each edit shows what it changed itself, on the lines of the file.
  await article("src/search.ts").getByText("limit = 10").waitFor();
  assert.equal(await article("src/search.ts").getByText("limit = 20").count(), 0);
  assert.equal(await pane.getByRole("button", { name: /Restore/ }).count(), 0);
  await choose(edits, "two");
  await article("src/search.ts").getByText("limit = 15").waitFor();
  assert.deepEqual(await paths(), ["src/search.ts", "src/limits.ts"]);
  await article("src/limits.ts").getByText("LIMIT = 20").waitFor();
  await shot("edit");
  await article("src/search.ts").locator('[data-sign="+"] [data-number="12"]').click();
  await preview.getByRole("textbox").fill("Why 20?");
  await preview.getByRole("button", { name: "Add to Message" }).click();

  // Text of a file with credentials is not kept, and a file elsewhere cannot be opened here.
  await choose(edits, "three");
  await article(".env").getByText("Not kept").waitFor();
  const outside = preview.getByRole("article", { name: /elsewhere\.md$/ });
  await outside.getByText("Notes").waitFor();
  assert.equal(await preview.getByRole("button", { name: "Open File" }).count(), 0);
  await shot("not-kept");
  const stored = [project.database, project.database + "-wal"].map((path) => Bun.file(path));
  const bytes = (
    await Promise.all(stored.map((x) => x.exists().then((y) => (y ? x.text() : ""))))
  ).join();
  assert.ok(bytes.includes("LIMIT = 20") && !bytes.includes("hidden-value"));
  await choose(edits, "");
  await article("src/search.ts").getByText("limit = 10").waitFor();
  assert.equal(await article("src/search.ts").getByText("limit = 15").count(), 0);
  await pane.getByRole("button", { name: "Restore all files" }).waitFor();

  await input.fill("Explain.");
  await page.locator('[data-tip="Send message"], [aria-label="Send message"]').first().click();
  await page.getByText("Explained.", { exact: true }).waitFor();
  assert.match(prompts[1], /Diff: Edit 2 of 3 of Turn “Raise the limit\.”/);
  assert.match(prompts[1], /src\/search\.ts:12/);

  // Edits stay with the turn after a restart of the page.
  await page.reload();
  await input.waitFor();
  await openHistory();
  await preview.getByText("No recorded file changes.").waitFor();
  assert.equal(await edits.count(), 0);
  await pane.getByLabel("Select turn").click();
  await page.getByRole("option").filter({ hasText: "Raise the limit" }).click();
  await choose(edits, "two");
  await article("src/limits.ts").waitFor();
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await shot("light");
  await page.setViewportSize({ width: 560, height: 800 });
  await shot("narrow");
  assert.deepEqual(errors, []);
  console.log("Verified single edits of a turn, while it runs and after, with comments on them.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(console.warn);
}
