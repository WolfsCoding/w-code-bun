// Run after build:web. Comments on the lines of a diff, from the click to what the agent reads.
// No provider is contacted. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { tip } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { root, git } = project;
const write = (path: string, text: string) => Bun.write(join(root, path), text);
const search = await Bun.file(join(root, "src/search.ts")).text();
git("switch", "-c", "feature/tag-filter");
await write("src/tags.ts", "export const tags = ['work', 'home'];\n");
git("add", ".");
git("commit", "-m", "Add project tags");
await write("src/search.ts", search.replace("limit = 10", "limit = 20"));

let ran = Promise.withResolvers<RunInput>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    ran.resolve(input);
    emit({ type: "text", value: "Done." });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 } });
  page.setDefaultTimeout(7000);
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
  const rail = (name: string) => tip(page, name).first();
  const panel = page.locator(".changes");
  const preview = page.getByRole("region", { name: "Changes preview" });
  const button = (name: string) => preview.getByRole("button", { name, exact: true });
  const number = (row: string, line: number) =>
    preview
      .locator(".patch-line", { hasText: row })
      .locator(`[data-number="${line}"]:not(.patch-sign)`)
      .last();
  const box = preview.getByRole("form", { name: "Comment on lines" });
  const text = box.getByRole("textbox");

  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await rail("Source Control").click();
  await panel.getByRole("button", { name: "Show Changes src/search.ts" }).click();
  await button("Stacked diff view").click();

  // A removed line, written while the files change on disk.
  await number("limit = 10", 12).click();
  await box.getByText("Comment on line 12 (removed)").waitFor();
  await text.fill("Why was this not enough?");
  await write("README.md", "# Orbit\n");
  await panel.getByLabel("Refresh").click();
  await panel.getByRole("button", { name: "Show Changes README.md" }).waitFor();
  assert.equal(await text.inputValue(), "Why was this not enough?");
  await text.press("Escape");
  assert.ok(await box.isVisible(), "Escape keeps a written comment and the diff");
  await shot("stacked");
  await text.press("Control+Enter");
  await box.waitFor({ state: "detached" });
  await page.getByText("Comment added to your next message.").waitFor();

  // A range in the split view covers its own column.
  await button("Split diff view").click();
  await number("limit = 20", 12).click();
  await number("const term", 13).click({ modifiers: ["Shift"] });
  await box.getByText("Comment on lines 12-13").waitFor();
  assert.equal(await preview.locator("[data-commented]").count(), 2);
  await text.fill("Read the limit from the settings.");
  await shot("split");
  await button("Add to Message").click();

  // The caret's line, without the pointer.
  await button("Comment on Line").click();
  await text.waitFor();
  await text.press("Escape");
  await box.waitFor({ state: "detached" });
  assert.ok(await preview.isVisible());

  // A line of a commit, among all of its files.
  await panel.getByRole("button", { name: "Commits", exact: true }).click();
  await panel.locator(".compare-commit").first().click();
  await number("export const tags", 1).click();
  await text.fill("Name these after the project.");
  await button("Add to Message").click();

  await rail("Conversation").click();
  const chips = page.locator(".chat-file");
  assert.deepEqual(await chips.allInnerTexts(), [
    "src/search.ts:12 (removed)",
    "src/search.ts:12-13",
    "src/tags.ts:1",
  ]);
  await shot("composer");
  await page.getByLabel("Message agent").fill("Please address these.");
  await page.getByLabel("Message agent").press("Enter");
  const { prompt } = await ran.promise;
  const from = prompt.indexOf("Please address these.");
  assert.match(
    prompt.slice(from).replace(/Diff: [0-9a-f]{7,} /, "Diff: <commit> "),
    new RegExp(
      [
        "Please address these.",
        "",
        "Comment on src/search.ts:12 (removed)",
        "Diff: Working Tree",
        "```diff",
        "-  const { query, limit = 10 } = options;",
        "```",
        "Why was this not enough?",
        "",
        "Comment on src/search.ts:12-13",
        "Diff: Working Tree",
        "```diff",
        "+  const { query, limit = 20 } = options;",
        "   const term = query.trim().toLowerCase();",
        "```",
        "Read the limit from the settings.",
        "",
        "Comment on src/tags.ts:1",
        "Diff: <commit> Add project tags",
        "```diff",
        "+export const tags = ['work', 'home'];",
        "```",
        "Name these after the project.",
      ]
        .join("\n")
        .replace(/[.*+?^${}()|[\]\\]/g, "\\$&"),
    ),
  );
  await page.getByRole("button", { name: "Open src/search.ts:12-13" }).click();
  const viewer = page.locator(".chat-viewer");
  await viewer.getByText("Read the limit from the settings.").waitFor();
  await shot("opened");
  await viewer.getByLabel("Close").click();
  await shot("sent");

  // A comment needs no message around it.
  ran = Promise.withResolvers();
  await rail("Source Control").click();
  await panel.getByRole("button", { name: "Uncommitted", exact: true }).click();
  await panel.getByRole("button", { name: "Show Changes src/search.ts" }).click();
  await number("limit = 20", 12).click();
  await text.fill("Is this enough?");
  await button("Add to Message").click();
  await rail("Conversation").click();
  await page.locator(".submit").first().click();
  const alone = (await ran.promise).prompt;
  assert.match(alone, /Comment on src\/search\.ts:12\n[\s\S]*Is this enough\?$/);
  assert.doesNotMatch(alone, /without additional text/);
  assert.deepEqual(errors, []);
  console.log("Verified comments on removed lines, ranges and commits, and what the agent reads.");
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
