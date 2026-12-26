// Run after build:web. Project actions that run by themselves: in a new worktree with a message
// held until they succeed, when its thread settles, and the page one serves. No provider is
// contacted. Pass a folder for screenshots.
import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { mkdir, realpath, rm } from "node:fs/promises";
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
const profile = await realpath(project.profile);
const free = Bun.serve({ port: 0, hostname: "127.0.0.1", fetch: () => new Response() });
const { port } = free;
const address = `http://127.0.0.1:${port}/`;
await free.stop(true);

// The setup ends once the test says how.
await Bun.write(
  join(profile, "setup.ts"),
  `const { WCODE_PROJECT_ROOT, WCODE_WORKTREE_PATH } = process.env;
if (WCODE_WORKTREE_PATH !== process.cwd()) throw Error("Wrong worktree");
console.log("Setting up from " + WCODE_PROJECT_ROOT.split(/[\\\\/]/).at(-1));
const result = Bun.file(process.argv[2]);
while (!(await result.text().catch(() => ""))) await Bun.sleep(50);
const code = Number(await result.text());
await result.delete();
if (!code) await Bun.write("node_modules/ready.txt", "ready");
console.log(code ? "Setup failed" : "Setup finished");
process.exit(code);
`,
);
await Bun.write(
  join(profile, "serve.ts"),
  `const page = "<title>Orbit preview</title><h1>Orbit</h1>";
Bun.serve({ port: ${port}, hostname: "127.0.0.1", fetch: () => new Response(page, { headers: { "content-type": "text/html" } }) });
console.log("Serving Orbit");
`,
);
const result = join(profile, "result");
const bun = `"${process.execPath}"`;

const runs: RunInput[] = [];
let ran = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  terminal: true,
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "text", value: "Done." });
    ran.resolve();
  },
});
const browser = await chromium.launch();
try {
  const context = await browser.newContext({ viewport: { width: 1550, height: 900 } });
  context.setDefaultTimeout(7000);
  const errors: string[] = [];
  const page = await context.newPage();
  page.on("pageerror", (error) => errors.push(error.message));
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  const shot = async (name: string) => {
    if (shots) await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const button = (name: string) => page.getByRole("button", { name, exact: true });
  const head = page.locator(".chat-head");
  const composer = page.getByLabel("Message agent");
  const queue = page.locator(".chat-queue");
  const tabs = page.locator(".term-tabs");
  const output = (text: string) =>
    page.locator(".term-session .xterm-rows").getByText(text).filter({ visible: true }).first();
  const editor = page.getByRole("dialog", { name: "Add Action" });

  async function add(name: string, command: string, options: string[], preview?: string) {
    await button("Add").click();
    await editor.getByLabel("Name", { exact: true }).fill(name);
    await editor.getByLabel("Command", { exact: true }).fill(command);
    if (preview) {
      await editor.getByLabel("Preview URL (optional)").fill("http://example.com");
      await button("Save action").click();
      await editor.getByText("Enter an HTTPS address").waitFor();
      await editor.getByLabel("Preview URL (optional)").fill(preview);
    }
    for (const option of options) await editor.getByLabel(option, { exact: true }).check();
    await shot("action-" + name.toLowerCase().replace(" ", "-"));
    await button("Save action").click();
    await button("Edit " + name).waitFor();
  }
  async function create(name: string) {
    await page.locator('[data-tip="Manage Worktrees"]').click();
    await page.locator(".wt-new").click();
    await choose(page.getByLabel("Base branch"), "release");
    await page.getByLabel("New branch", { exact: true }).fill(name);
    await button("Create and Open").click();
    await page.locator("dialog.worktrees").waitFor({ state: "detached" });
    const line = project.git("worktree", "list", "--porcelain").split("\n\n");
    const root = line.find((text) => text.endsWith("refs/heads/" + name))!.split("\n")[0];
    return realpath(root.slice("worktree ".length));
  }

  await page.goto(host.url);
  await page.locator(".we-input").first().waitFor();
  await head.getByRole("button", { name: "Add project action", exact: true }).click();
  const created = "Run automatically on worktree creation";
  await add("Set up", `cd . && ${bun} "${join(profile, "setup.ts")}" "${result}"`, [
    created,
    "Wait for it to finish before the agent starts",
  ]);
  await add(
    "Serve",
    `${bun} "${join(profile, "serve.ts")}"`,
    ["Stop this action when the thread settles", "Open preview automatically when this action runs"],
    address,
  );
  await add("Clean up", "rmdir /s /q node_modules", [
    "Run in the thread’s worktree when the thread settles",
  ]);
  await shot("actions");
  await page
    .getByRole("dialog", { name: "Settings" })
    .getByRole("button", { name: "Close", exact: true })
    .click();

  // A message waits for the setup, and starts when it succeeds.
  const filter = await create("w/tag-filter");
  await output("Setting up from orbit").waitFor();
  await page.getByText("This worktree is being set up.").waitFor();
  await composer.fill("Filter projects by tag");
  await composer.press("Enter");
  await queue.getByText("Filter projects by tag").waitFor();
  await shot("setup-running");
  assert.equal(runs.length, 0);
  await Bun.write(result, "0");
  await ran.promise;
  await output("Setup finished").waitFor();
  await queue.waitFor({ state: "detached" });
  await page.getByText("This worktree is being set up.").waitFor({ state: "detached" });
  assert.equal(await realpath(runs[0].cwd), filter);
  assert.match(runs[0].prompt, /Filter projects by tag/);
  assert.ok(existsSync(join(filter, "node_modules", "ready.txt")));
  await shot("setup-finished");

  // The server of an action opens as a preview, and again from the menu.
  const opened = context.waitForEvent("page");
  await head.getByRole("button", { name: "Project actions", exact: true }).click();
  await page.getByRole("menuitem", { name: "Serve", exact: true }).click();
  const preview = await opened;
  await preview.waitForURL(address);
  assert.equal(await preview.title(), "Orbit preview");
  await preview.close();
  await head.getByRole("button", { name: "Project actions", exact: true }).click();
  await shot("actions-menu");
  const again = context.waitForEvent("page");
  await page.getByRole("menuitem", { name: "Open preview of Serve" }).click();
  await (await again).close();

  // Settling the thread stops the server and cleans the worktree, whose setup tab stays.
  await page
    .locator(".threadbar")
    .getByText("Filter projects by tag")
    .first()
    .click({ button: "right" });
  await page.getByRole("menuitem", { name: "Settle", exact: true }).click();
  await tabs.getByText("Clean up", { exact: true }).waitFor({ state: "detached" });
  await tabs.getByText("Serve", { exact: true }).waitFor({ state: "detached" });
  const end = Date.now() + 10_000;
  const serving = () =>
    fetch(address).then(
      () => true,
      () => false,
    );
  while (existsSync(join(filter, "node_modules")) || (await serving())) {
    assert.ok(Date.now() < end, "The server was stopped and the worktree cleaned");
    await Bun.sleep(50);
  }
  await shot("settled");

  // A setup that fails says so and keeps the message.
  ran = Promise.withResolvers();
  await create("w/sorting");
  await output("Setting up from orbit").waitFor();
  await composer.fill("Sort projects by name");
  await composer.press("Enter");
  await queue.getByText("Sort projects by name").waitFor();
  await Bun.write(result, "3");
  await page.getByText("Set up did not finish in the new worktree. Your message still waits").waitFor();
  await output("Setup failed").waitFor();
  await shot("setup-failed");
  assert.equal(runs.length, 1);
  await queue.getByRole("button", { name: /send/i }).first().click();
  await ran.promise;
  assert.equal(runs.length, 2);
  assert.deepEqual(errors, []);
  console.log("Verified setup output, held messages, a failed setup, settle actions and previews.");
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
