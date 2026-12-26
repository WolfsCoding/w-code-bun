// Run after build:web. Opens prompt links as Windows does, through the forwarder, but without
// registering a scheme. The clone comes from a local repository. Screenshots go to the folder
// given, or artifacts/prompt-links.
import assert from "node:assert/strict";
import { mkdir, readdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { promptLinks } from "@w-code/connect/promptLinks";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { dismiss, draftOf } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/prompt-links");
await mkdir(shots, { recursive: true });
const project = await fixture();
const git = (cwd: string, ...args: string[]) => {
  const { exitCode, stderr } = Bun.spawnSync(["git", ...args], { cwd });
  assert.equal(exitCode, 0, stderr.toString());
};
git(project.root, "init", "-q", "-b", "main");
git(project.root, "remote", "add", "origin", "git@github.com:acme/orbit.git");
const remote = join(project.profile, "remote");
await mkdir(remote);
git(remote, "init", "-q", "-b", "main");

/** What Windows runs for a link. */
const forward = async (...args: string[]) => {
  const waiting = join(project.profile, "connect-callback");
  const forwarder = Bun.spawn([
    process.execPath,
    repoPath("apps/web/src/pages/account/callback.js"),
    waiting,
    ...args,
  ]);
  assert.equal(await forwarder.exited, 0);
};
const link = (values: Record<string, string>) => "w-code://new?" + new URLSearchParams(values);

const runs: RunInput[] = [];
let arrived = () => {};
const links = promptLinks(project.profile, () => arrived());
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  promptLinks: links.take,
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done." });
  },
});
const browser = await chromium.launch();
try {
  const context = await browser.newContext({
    viewport: { width: 1550, height: 824 },
    reducedMotion: "reduce",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(5000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  // The workbench asks the installed CLIs for their models. This one is always the same.
  await page.route("**/api/models", (route) =>
    route.fulfill({
      json: route.request().postData()?.includes("claude")
        ? [
            { id: "claude-opus-5-5", name: "Opus 5.5" },
            { id: "claude-sonnet-5-5", name: "Sonnet 5.5" },
          ]
        : [{ id: "gpt-6.3-astra", name: "GPT-6.3 Astra" }],
    }),
  );
  await page.route("**/api/cloneProject", (route) => {
    const [url, folder] = route.request().postDataJSON();
    assert.equal(url, "https://github.com/acme/rocket.git");
    return route.continue({ postData: JSON.stringify([remote, folder]) });
  });
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const chat = page.locator(".agent-chat");
  const holds = (value: string) =>
    page.waitForFunction(
      (text) =>
        document.querySelector<HTMLTextAreaElement>("[aria-label='Message agent']")?.value === text,
      value,
    );

  // A link that came before the app was open waits for it.
  await forward(link({ prompt: "Rate my & your naming\n\n100%" }));
  await page.goto(host.url);
  await holds("Rate my & your naming\n\n100%");
  await page.getByText("Prompt added from a link. Read it before you send.").waitFor();
  await page.screenshot({ path: join(shots, "1-no-project.png") });
  arrived = () => void page.evaluate(() => dispatchEvent(new Event("prompt-link")));

  // The next one gets a thread of its own, in the project of its repository and with its model.
  await forward(
    link({ prompt: "Fix the build", repo: "Acme/Orbit", provider: "claude", model: "sonnet 5.5" }),
  );
  await holds("Fix the build");
  await chat.getByText("Sonnet 5.5").first().waitFor();
  await chat.getByText("orbit", { exact: true }).first().waitFor();
  await page.screenshot({ path: join(shots, "2-project.png") });
  await page.locator(".threadbar").getByText("No project").first().waitFor();

  // Without its model the default stands in, and the notice says so.
  await forward(link({ prompt: "Again", repo: "acme/orbit", provider: "codex", model: "gpt-1" }));
  await holds("Again");
  await page.getByText("The link asked for gpt-1, which Codex does not offer here").waitFor();

  // Hidden characters are taken out, and the prompt waits for a decision.
  await forward(link({ prompt: "Delete\u200B noth\u{E0041}ing" }));
  const question = page.getByRole("alertdialog");
  await question.getByText("W Code removed 2 hidden characters.").waitFor();
  await page.screenshot({ path: join(shots, "3-hidden.png") });
  assert.equal(await draftOf(composer), "Again");
  await question.getByRole("button", { name: "Add prompt" }).click();
  await holds("Delete nothing");

  // A repository that is not here is cloned only after the user chose the folder.
  await forward(link({ prompt: "Start the engine", repo: "acme/rocket", provider: "claude" }));
  await question.getByText("You don't have acme/rocket").waitFor();
  await page.screenshot({ path: join(shots, "4-missing.png") });
  await question.getByRole("button", { name: "Clone acme/rocket" }).click();
  const folder = page.getByRole("combobox");
  await page.getByText("Select where to clone").waitFor();
  assert.match(await folder.inputValue(), /rocket$/);
  await page.screenshot({ path: join(shots, "5-clone.png") });
  await folder.fill(join(project.profile, "rocket"));
  await folder.press("Control+Enter");
  await chat.getByText("rocket", { exact: true }).first().waitFor();
  await holds("Start the engine");
  await chat.getByText("Opus 5.5").first().waitFor();

  await forward(link({ prompt: "Just think", repo: "acme/moon" }));
  await question.getByRole("button", { name: "Use without project" }).click();
  await holds("Just think");

  // What is not a prompt link never gets here, and a broken one says what is wrong.
  await forward("w-code://open?prompt=Hi");
  await forward(link({ prompt: "Hi" }), "--eval");
  await forward("https://example.test/new?prompt=Hi");
  assert.deepEqual(await readdir(join(project.profile, "links")), []);
  await forward(link({ prompt: "Hi", repo: "https://evil.test/a/b" }));
  await dismiss(page, "This link names a repository W Code cannot read.");
  assert.equal(await draftOf(composer), "Just think");
  assert.deepEqual(runs, [], "a link must never send");

  // Links are copied from the composer and from a sent message, and lead back to the same prompt.
  const copy = async (name: string) => {
    await page.keyboard.press("Control+Shift+p");
    await page.getByRole("combobox", { name: "Type a command" }).fill(name);
    await page.getByRole("option", { name, exact: true }).click();
    await dismiss(page, "Copied the prompt link.");
    return page.evaluate(() => navigator.clipboard.readText());
  };
  await forward(
    link({ prompt: "Fix the build", repo: "acme/orbit", provider: "claude", model: "sonnet 5.5" }),
  );
  await holds("Fix the build");
  assert.equal(await copy("Copy prompt link"), "w-code://new?prompt=Fix+the+build");
  const full = link({
    ...{ prompt: "Fix the build", repo: "acme/orbit" },
    ...{ provider: "claude", model: "claude-sonnet-5-5" },
  });
  assert.equal(await copy("Copy prompt link with repo and model"), full);
  await composer.press("Enter");
  await chat.getByText("Done.").first().waitFor();
  await page.waitForFunction(() => !document.querySelector(".notice"), undefined, { timeout: 10_000 });
  await chat.getByText("Fix the build", { exact: true }).last().hover();
  await chat.getByRole("button", { name: "Copy prompt link" }).click();
  await chat.getByRole("button", { name: "Copied" }).waitFor();
  assert.equal(
    await page.evaluate(() => navigator.clipboard.readText()),
    "w-code://new?prompt=Fix+the+build",
  );
  await page.screenshot({ path: join(shots, "6-message.png") });
  assert.equal(runs.length, 1);
  assert.deepEqual(errors, []);
  console.log("Prompt links work. Screenshots: " + shots);
} catch (error) {
  for (const page of browser.contexts().flatMap((context) => context.pages()))
    await page.screenshot({ path: join(shots, "failed.png") });
  throw error;
} finally {
  links.close();
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
