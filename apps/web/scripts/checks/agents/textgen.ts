// Run after build:web. Generated thread titles and commit messages, end to end with the fake CLI.
// Screenshots go to the folder given, or artifacts/textgen.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { callOverRequests, choose, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { generateTextWith, type TextRequest } from "@w-code/agents/textGeneration";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/textgen");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { root } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString();
}
git("init", "-b", "main");
for (const [key, value] of Object.entries({
  "user.name": "Example",
  "user.email": "example@example.invalid",
  "commit.gpgSign": "false",
  "core.hooksPath": "/dev/null",
  "core.autocrlf": "false",
}))
  git("config", key, value);
git("add", ".");
git("commit", "-m", "Add project search");

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const calls: TextRequest[] = [];
let mode = "text";
let gate = Promise.resolve();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (_, emit) => emit({ type: "text", value: "Search ignores case now." }),
  async generate(request) {
    // apps/web/scripts/checks/chat/suggestion.ts covers these.
    if (request.keys.some((key) => key === "suggestion")) throw Error("No suggestion");
    calls.push(request);
    await gate;
    return generateTextWith(request, [process.execPath, fake, request.provider, mode]);
  },
});
/** Holds every model call until the returned function is called. */
function hold() {
  const { promise, resolve } = Promise.withResolvers<void>();
  gate = promise;
  return resolve;
}
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.setDefaultTimeout(6000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const bar = page.locator(".threadbar");
  const row = (title: string) => bar.getByRole("button", { name: title, exact: true });
  const busy = bar.locator('.tb-open[aria-busy="true"]');
  const composer = page.getByLabel("Message agent");
  const dialog = page.getByRole("dialog", { name: "Settings" });
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  const message = page.getByLabel("Commit Message", { exact: true });
  const write = tip(page, "Generate commit message");
  async function shot(name: string) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function start(text: string) {
    await page.keyboard.press("Control+n");
    await page.getByText(/^What should we build in/).waitFor();
    await composer.fill(text);
    await composer.press("Enter");
  }
  async function menu(title: string, item: string) {
    await row(title).click({ button: "right" });
    await page.getByRole("menuitem", { name: item, exact: true }).click();
  }
  async function settings(name: string) {
    await page.keyboard.press("Control+,");
    await dialog.getByRole("button", { name, exact: true }).click();
  }
  const close = async () => {
    await dialog.getByRole("button", { name: "Close", exact: true }).click();
    await dialog.waitFor({ state: "detached" });
  };
  const messageIs = (text: string) =>
    page.waitForFunction(
      (text) =>
        document.querySelector<HTMLTextAreaElement>('[aria-label="Commit Message"]')?.value === text,
      text,
    );
  await callOverRequests(page);
  await page.goto(host.url);
  await row("Improve project search").waitFor();

  // The message is the title until the model's one arrives.
  const first = "make search ignore case, and tell me when you are done";
  let release = hold();
  await start(first);
  await row(first).waitFor();
  await busy.waitFor();
  await page.locator(".chat-head .titling").waitFor();
  await shot("title-pending");
  release();
  await row("Case-insensitive search").waitFor();
  await busy.waitFor({ state: "detached" });
  await shot("title");
  assert.equal(calls.length, 1);
  assert(calls[0].prompt.includes(first));
  assert(!calls[0].prompt.includes("Search ignores case now."));

  // A name typed while the model writes stays.
  release = hold();
  await start("add tags to the results");
  await busy.waitFor();
  await menu("add tags to the results", "Rename Thread");
  await bar.getByLabel("Thread title").fill("My tags");
  await bar.getByLabel("Thread title").press("Enter");
  release();
  await busy.waitFor({ state: "detached" });
  await row("My tags").waitFor();
  assert.equal(calls.length, 2);

  // Regenerate replaces it, because the user asked.
  release = hold();
  await menu("My tags", "Regenerate Title");
  await busy.waitFor();
  await row("My tags").click({ button: "right" });
  assert(await page.getByRole("menuitem", { name: "Regenerating Title…" }).isDisabled());
  await shot("title-menu");
  await page.keyboard.press("Escape");
  release();
  await row("Search casing").waitFor();
  assert(calls[2].prompt.includes('The previous title was "My tags"'));

  // A failure is silent for a new thread and explained when the user asked.
  mode = "fail";
  await start("sort by name");
  await row("sort by name").waitFor();
  await busy.waitFor({ state: "detached" });
  assert.equal(await page.locator(".notice").count(), 0);
  await tip(page, "Thread actions").click();
  await page.getByRole("menuitem", { name: "More", exact: true }).click();
  await page.getByText("Regenerate title", { exact: true }).click();
  await page.locator(".notice").getByText("Codex: rate limited").waitFor();
  await row("sort by name").waitFor();
  await page.locator(".notice").getByRole("button", { name: "Dismiss" }).click();
  assert.equal(calls.length, 5);

  // The commit button describes every change, and only the staged ones once there are some.
  await Bun.write(join(root, "src/tags.ts"), "export const everyChange = 1;\n");
  await Bun.write(join(root, "src/project.ts"), "export const stagedChange = 1;\n");
  await Bun.write(join(root, ".env"), "TOKEN=hunter2\n");
  await tip(page, "Source Control").click();
  await write.click();
  await page.getByRole("status").getByText("Codex: rate limited").waitFor();
  assert.equal(await message.inputValue(), "");
  await shot("commit-failed");
  mode = "text";
  release = hold();
  await write.click();
  await tip(page, "Stop generating").waitFor();
  release();
  const generated = "Ignore case in project search\n\n- Trim the query first";
  await messageIs(generated);
  await page.getByText("Not sent, because the name suggests secrets: .env").waitFor();
  await shot("commit");
  const every = calls.at(-1)!.prompt;
  assert(every.includes("everyChange") && every.includes("stagedChange"));
  assert(every.includes("Recent commit subjects:\nAdd project search"));
  assert(!every.includes("hunter2"));
  assert(await write.isDisabled());
  assert.equal(git("log", "--format=%s").trim(), "Add project search");

  git("add", "src/project.ts");
  await page.locator(".changes").getByLabel("Refresh").click();
  await page.locator('.changes-file [aria-label="Stage src/project.ts"]:checked').waitFor();
  await message.fill("");
  await write.click();
  await messageIs(generated);
  const staged = calls.at(-1)!.prompt;
  assert(staged.includes("stagedChange") && !staged.includes("everyChange"));

  // What is typed while the model writes stays, and Stop ends the call.
  await message.fill("");
  release = hold();
  await write.click();
  await tip(page, "Stop generating").waitFor();
  await message.fill("Typed by hand");
  release();
  await write.waitFor();
  assert.equal(await message.inputValue(), "Typed by hand");
  await message.fill("");
  mode = "hang";
  await write.click();
  await tip(page, "Stop generating").click();
  await write.waitFor();
  assert.equal(await message.inputValue(), "");
  mode = "text";
  await tip(page, "Conversation").click();

  // Settings are saved, reach the next call and can be overridden for one project.
  await settings("Threads");
  await field("Text generation model").click();
  const modelPicker = page.getByRole("dialog", { name: "Choose model" });
  await modelPicker.getByRole("button", { name: "Claude Code", exact: true }).click();
  await modelPicker.getByRole("option", { name: /haiku/i }).first().click();
  await dialog.getByRole("button", { name: "Advanced", exact: true }).click();
  await field("Thread title instructions").fill("Use German.\nStay short.");
  await field("Thread title instructions").blur();
  await field("Thread title instructions").scrollIntoViewIfNeeded();
  await shot("settings-threads");
  await dialog.getByRole("button", { name: "Source control & issues", exact: true }).click();
  await choose(field("Commit and pull request writing"), "custom");
  await field("Custom commit and pull request instructions").fill("Start with the area.");
  await field("Custom commit and pull request instructions").blur();
  await shot("settings-commits");
  await field("Project scope").click();
  await page.getByRole("option", { name: "orbit", exact: true }).click();
  await Promise.all([
    page.waitForResponse((response) => response.url().endsWith("/api/preferences")),
    choose(field("Commit and pull request writing"), "conventional"),
  ]);
  await close();
  await page.reload();
  await row("Search casing").waitFor();
  await settings("Threads");
  assert.match(await field("Text generation model").innerText(), /haiku/i);
  await dialog.getByRole("button", { name: "Advanced", exact: true }).click();
  assert.equal(await field("Thread title instructions").inputValue(), "Use German.\nStay short.");
  await close();
  await start("highlight the matches");
  await busy.waitFor({ state: "detached" });
  await row("Case-insensitive search").nth(1).waitFor();
  assert.equal(calls.at(-1)!.provider, "claude");
  assert.equal(calls.at(-1)!.model, "claude-haiku-5-5");
  assert(calls.at(-1)!.prompt.endsWith("Use German.\nStay short."));
  await tip(page, "Source Control").click();
  await write.click();
  await messageIs(generated);
  assert(calls.at(-1)!.prompt.includes("Use Conventional Commits"));
  assert(!calls.at(-1)!.prompt.includes("Start with the area."));
  await tip(page, "Conversation").click();

  // Switched off, a new thread asks no model.
  await settings("Projects");
  await field("Generate thread titles").click();
  await close();
  const before = calls.length;
  await start("explain the ranking");
  await row("explain the ranking").waitFor();
  await page.locator(".chat-log").getByText("Search ignores case now.").waitFor();
  assert.equal(calls.length, before);

  // The Usage dialog counts them as text, never as turns.
  await page
    .getByRole("navigation", { name: "Pages" })
    .getByRole("button", { name: "Usage", exact: true })
    .click();
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  await usage.getByRole("button", { name: "Tokens", exact: true }).click();
  await usage.locator(".us-sub").getByText("0 turns · 0 threads").waitFor();
  await usage.getByRole("button", { name: "Thread", exact: true }).click();
  await usage.getByRole("row", { name: /Thread titles \(4\)/ }).waitFor();
  await usage.getByRole("row", { name: /Commit messages \(4\)/ }).waitFor();
  await usage.getByText("Generated text", { exact: true }).scrollIntoViewIfNeeded();
  await shot("usage");
  assert.deepEqual(errors, []);
  console.log(
    "Text generation passed: titles, renames, regenerate, failures, commit messages, settings, usage.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
