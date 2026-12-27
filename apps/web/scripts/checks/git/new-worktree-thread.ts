// Run after build:web. Starts threads in new worktrees from the message box, with the branch named
// by a fake model. No provider is contacted. Screenshots go to the folder given, or
// artifacts/new-worktree-thread.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import type { RunInput } from "@w-code/agents";
import { generateTextWith } from "@w-code/agents/textGeneration";
import { startHost } from "@w-code/server";
import type { Thread } from "@w-code/contracts";
import { choose, draftOf } from "@w-code/testing/ui";
import { worktreeFixture } from "@w-code/testing/worktreeFixture";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/new-worktree-thread");
await mkdir(shots, { recursive: true });
const project = await worktreeFixture();
const { git } = project;
const root = await realpath(project.root);
const profile = await realpath(project.profile);
await Bun.write(
  join(profile, "setup.ts"),
  `const result = Bun.file(process.argv[2]);
while (!(await result.text().catch(() => ""))) await Bun.sleep(50);
await Bun.write("ready.txt", "ready");
console.log("Setup finished");
`,
);
const result = join(profile, "result");

const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
let named = Promise.withResolvers<void>();
let canName = true;
const runs: RunInput[] = [];
let ran = Promise.withResolvers<RunInput>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  terminal: true,
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done." });
    ran.resolve(input);
  },
  async generate(request) {
    if (!request.keys.some((key) => key === "branch")) throw Error("No text");
    await named.promise;
    if (!canName) throw Error("No name");
    return generateTextWith(request, [process.execPath, fake, request.provider, "text"]);
  },
});
async function api(name: string, ...args: unknown[]) {
  const response = await fetch(host.origin + "/api/" + name, {
    method: "POST",
    headers: { origin: host.origin, authorization: "Bearer " + new URL(host.url).hash.slice(1) },
    body: JSON.stringify(args),
  });
  if (!response.ok) throw Error(await response.text());
  return response.json();
}
// Exercise the local base and an unprefixed model name independently of the defaults.
await api("preferences", "device", { worktreeFromRemote: false, branchPrefix: "" });
const browser = await chromium.launch();
const page = await browser.newPage({
  viewport: { width: 1450, height: 900 },
  reducedMotion: "reduce",
});
try {
  page.setDefaultTimeout(8000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const composer = page.getByRole("textbox", { name: "Message agent" });
  const context = page.locator(".chat-context");
  const place = context.getByRole("button", { name: /^Workspace: / });
  const base = context.getByRole("button", { name: /^Start from / });
  const item = (name: string) => page.getByRole("menuitemradio", { name });
  const labelled = (name: string) => context.getByRole("button", { name, exact: true }).waitFor();
  const blank = async () => {
    await page.keyboard.press("Control+n");
    await page.locator(".agent-chat.draft").waitFor();
    await place.waitFor();
  };
  const send = async (text: string) => {
    ran = Promise.withResolvers();
    await composer.fill(text);
    await composer.press("Enter");
  };
  const branchOf = (cwd: string) =>
    Bun.spawnSync(["git", "branch", "--show-current"], { cwd }).stdout.toString().trim();
  const branches = () => git("branch", "--format=%(refname:short)").split("\n");

  // The checkout is the default. A new worktree starts from any branch.
  await page.goto(host.url);
  await composer.waitFor();
  await blank();
  await labelled("Workspace: Current checkout");
  assert.equal(await base.count(), 0);
  await place.click();
  await shot("1-workspace-menu");
  await item("New worktree").click();
  await labelled("Start from main");
  await base.click();
  const search = page.getByRole("combobox", { name: "Search branches" });
  await search.fill("nothing");
  await page.getByText("No matching branches.").waitFor();
  await search.fill("");
  await shot("2-base-picker");
  await search.fill("rel");
  await search.press("Enter");
  await labelled("Start from release");

  // Writing the message makes the worktree, which nothing shows until it is sent.
  const ahead = page.waitForResponse((r) => r.url().endsWith("/api/prepareWorktree") && r.ok());
  await composer.fill("Make search");
  assert.deepEqual((await ahead).request().postDataJSON(), [root, "release", false]);
  assert.equal((await api("worktreeStart", root)).trees.length, 3);

  // The message stays in the box until the worktree is there.
  await send("Make search ignore case");
  await page.getByText("Creating a worktree…").waitFor();
  assert.equal(await draftOf(composer), "Make search ignore case");
  assert(await place.isDisabled());
  assert.equal(runs.length, 0);
  await shot("3-creating");
  named.resolve();
  const first = await ran.promise;
  assert.notEqual(await realpath(first.cwd), root);
  assert.equal(branchOf(first.cwd), "feat/ignore-case");
  assert.equal(git("rev-parse", "feat/ignore-case"), git("rev-parse", "release"));
  assert.equal(git("branch", "--show-current"), "main");
  await page.locator(".answer", { hasText: "Done." }).waitFor();
  assert.equal(await draftOf(composer), "");
  await page.locator(".wc-branch").getByText("feat/ignore-case").waitFor();
  await shot("4-started");

  // Another thread can join that worktree.
  await blank();
  await place.click();
  await shot("5-current-worktree");
  await item("Current checkout").click();
  await labelled("Workspace: Current checkout");
  await place.click();
  await item("Previous worktree").click();
  await send("Test the search");
  assert.equal((await ran.promise).cwd, first.cwd);
  await page.locator(".answer", { hasText: "Done." }).waitFor();

  // As the default it holds for every new thread, and naming does not need a model.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Threads", exact: true }).click();
  await settings.getByLabel("Project scope", { exact: true }).click();
  await page.getByRole("option", { name: "orbit", exact: true }).click();
  await choose(settings.getByLabel("Default workspace", { exact: true }), "worktree");
  await settings.getByLabel("Default workspace", { exact: true }).scrollIntoViewIfNeeded();
  await shot("6-settings-threads");
  await settings.getByRole("button", { name: "Worktrees", exact: true }).click();
  await choose(settings.getByLabel("Worktree branch naming", { exact: true }), "custom");
  await settings.getByLabel("Branch naming instructions", { exact: true }).waitFor();
  assert.equal(await settings.getByLabel("Branch prefix", { exact: true }).count(), 0);
  await shot("6-settings");
  await choose(settings.getByLabel("Worktree branch naming", { exact: true }), "static");
  await settings.getByLabel("Branch prefix", { exact: true }).fill("w");
  await settings.getByLabel("Branch prefix", { exact: true }).press("Enter");
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  canName = false;
  await blank();
  await labelled("Workspace: New worktree");
  await labelled("Start from main");
  await send("Sort projects by name");
  assert.equal(branchOf((await ran.promise).cwd), "w/sort-projects-by-name");
  await page.locator(".answer", { hasText: "Done." }).waitFor();

  // A branch that is gone keeps the message.
  await blank();
  await base.click();
  await page.getByRole("option", { name: "release" }).click();
  await labelled("Start from release");
  git("branch", "-m", "release", "stable");
  await send("Pin a project");
  await page.getByText("There is no branch release anymore.").waitFor();
  assert.equal(await draftOf(composer), "Pin a project");
  await base.click();
  await page.getByRole("option", { name: "stable" }).click();

  await labelled("Start from stable");
  await shot("7-gone-branch");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some(
          ({ worktree, messages }: Thread) => worktree && messages[0]?.text === "Pin a project",
        ),
  );
  await send("Pin a project");
  assert.equal(git("rev-parse", branchOf((await ran.promise).cwd)), git("rev-parse", "stable"));
  await saved;
  await page.locator(".answer", { hasText: "Done." }).waitFor();

  // What the project sets up in a worktree holds the message, as in one made by hand.
  const bun = `"${process.execPath}"`;
  await api("updateProject", (await api("init")).projects[0].id, {
    actions: [
      {
        ...{ id: "setup", name: "Set up", icon: "play", runOnWorktreeCreate: true, async: false },
        command: `cd . && ${bun} "${join(profile, "setup.ts")}" "${result}"`,
      },
    ],
  });
  await page.reload();
  await page.locator(".answer").waitFor();
  await blank();
  await send("Tag a project");
  await page.getByText("This worktree is being set up.").waitFor();
  await page.locator(".chat-queue").getByText("Tag a project").waitFor();
  const before = runs.length;
  await shot("8-setup");
  await Bun.write(result, "0");
  const { cwd } = await ran.promise;
  assert.equal(runs.length, before + 1);
  assert(existsSync(join(cwd, "ready.txt")));

  // Light, and as narrow as the panel gets.
  await blank();
  await place.waitFor();
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await base.click();
  await shot("9-light");
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 440, height: 700 });
  for (const button of [place, base]) await button.click({ trial: true });
  await shot("10-narrow");
  assert(!existsSync(join(root, "ready.txt")));
  assert(branches().includes("stable"));
  assert.deepEqual(errors, []);
  console.log("Threads start in new worktrees. Screenshots: " + shots);
} catch (error) {
  await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
