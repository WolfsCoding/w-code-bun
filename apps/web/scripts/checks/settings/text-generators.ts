// Run after build:web. Adds a made-up model API in Settings, lets it write a commit message and
// removes it again. No request leaves this computer. Screenshots go to the folder given, or
// artifacts/text-generators.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { generateTextWith } from "@w-code/agents/textGeneration";
import { textApiServer } from "@w-code/agents/fixtures/text-apis";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/text-generators");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { root } = project;
const env = Object.fromEntries(Object.entries(process.env).filter(([key]) => !key.startsWith("GIT_")));
function git(...args: string[]) {
  const proc = Bun.spawnSync(["git", ...args], { cwd: root, env });
  if (proc.exitCode) throw Error(proc.stderr.toString());
  return proc.stdout.toString().trim();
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

const fake = textApiServer();
const cli = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const agents: string[] = [];
const kept = new Map<string, SecretStore>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  // Without this the host asks the installed CLIs who is signed in.
  run: async () => {},
  mcpSecrets: (key) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!,
  generate(request) {
    agents.push(request.provider);
    return generateTextWith(request, [process.execPath, cli, request.provider, "text"]);
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  const errors: string[] = [];
  const answers: Promise<string>[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  page.on("response", (response) => {
    if (response.url().includes("/api/")) answers.push(response.text().catch(() => ""));
  });
  page.setDefaultTimeout(6000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Add a text generator", exact: true });
  const field = (name: string) => dialog.getByLabel(name, { exact: true });
  const add = dialog.getByRole("button", { name: "Add generator", exact: true });
  const row = settings.locator('[id^="pref-api:"]');
  const provider = settings.getByLabel("Text generation model", { exact: true });
  const modelIs = async (id: string) =>
    page.waitForFunction(([field, id]) => (field as HTMLInputElement).value === id, [
      await field("Model").elementHandle(),
      id,
    ] as const);
  const capture = async (name: string) => {
    await page.evaluate(() => document.fonts.ready);
    const theme = (name: string) =>
      page
        .locator(".workbench")
        .first()
        .evaluate((el, name) => el.setAttribute("data-theme", name), name);
    const shot = (suffix: string) =>
      page.screenshot({ path: join(shots, name + suffix + ".png"), animations: "disabled" });
    await shot("-dark");
    await page.setViewportSize({ width: 700, height: 900 });
    await shot("-narrow");
    await page.setViewportSize({ width: 1450, height: 900 });
    await theme("light");
    await shot("-light");
    await theme("midnight");
  };
  const open = async (name: string) => {
    await page.keyboard.press("Control+,");
    await button(name).click();
  };
  const close = async () => {
    await button("Close").click();
    await settings.waitFor({ state: "detached" });
  };
  await page.goto(host.url);
  await page.locator(".threadbar").waitFor();

  // The known services have their address, so only the key is asked for. The request stays here.
  await open("Providers");
  await button("Add generator").click();
  const asked = Promise.withResolvers<unknown>();
  await page.route("**/api/textApiModels", async (route) => {
    asked.resolve(route.request().postDataJSON());
    await route.fulfill({ json: ["claude-large", "claude-haiku"] });
  });
  await choose(field("Service"), "anthropic");
  await field("API key").fill("made-up");
  assert.equal(await field("Base URL").count(), 0);
  await dialog.getByRole("button", { name: "Show models" }).click();
  assert.deepEqual(await asked.promise, [
    { kind: "anthropic", label: "Anthropic", url: "https://api.anthropic.com/v1", key: "made-up" },
  ]);
  // The small model is the one these texts need.
  await modelIs("claude-haiku");
  await page.unroute("**/api/textApiModels");

  // Another service forgets the key that was typed for the first.
  await choose(field("Service"), "custom");
  assert.equal(await field("API key (optional)").inputValue(), "");
  await field("Base URL").fill(fake.openai);
  await field("API key (optional)").fill("wrong-key");
  await dialog.getByRole("button", { name: "Show models" }).click();
  await dialog.getByRole("alert").getByText("rejected the API key", { exact: false }).waitFor();
  assert(!(await dialog.innerText()).includes("wrong-key"));
  await capture("refused");
  await field("API key (optional)").fill(fake.key);
  await field("Label (optional)").fill("My models");
  await dialog.getByRole("button", { name: "Show models" }).click();
  await modelIs("maker/mini:free");
  await capture("add");
  await add.click();
  await dialog.waitFor({ state: "detached" });
  await row.getByText("maker/mini:free", { exact: true }).waitFor();
  await row.getByRole("button", { name: "Show models" }).click();
  const catalog = page.getByRole("dialog", { name: "Models for My models" });
  await catalog.getByText("maker/mini:free", { exact: true }).waitFor();
  await catalog.getByLabel("Search models").fill("large");
  await catalog.getByText("maker/large", { exact: true }).waitFor();
  assert.equal(await catalog.getByText("maker/mini:free", { exact: true }).count(), 0);
  await catalog.getByRole("button", { name: "Done" }).click();
  await row.getByRole("button", { name: "Test", exact: true }).click();
  await row.getByText("maker/mini:free · Works", { exact: true }).waitFor();
  await row.scrollIntoViewIfNeeded();
  assert.equal(await settings.getByText("Signed in", { exact: false }).count(), 0);
  await capture("providers");

  // A model that does not answer is not saved.
  await button("Change the model of My models").click();
  const change = page.getByRole("dialog", { name: "Change the model of My models", exact: true });
  await change.getByLabel("Model", { exact: true }).fill("gone");
  await change.getByRole("button", { name: "Save", exact: true }).click();
  await change.getByRole("alert").getByText("does not have that model", { exact: false }).waitFor();
  await change.getByLabel("Model", { exact: true }).fill("maker/large");
  await change.getByRole("button", { name: "Save", exact: true }).click();
  await row.getByText("maker/large", { exact: true }).waitFor();

  // Once chosen, it writes the message of a commit without starting an agent.
  await button("Threads").click();
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await provider.click();
  await page.getByRole("dialog",{name:"Choose model"}).getByRole("option",{name:"My models · maker/large"}).click();
  await saved;
  await provider.getByText("My models · maker/large").waitFor();
  assert.equal(await settings.getByLabel("Codex text model", { exact: true }).count(), 0);
  await provider.scrollIntoViewIfNeeded();
  await capture("threads");
  await close();
  await tip(page, "Source Control").click();
  await page.locator(".changes-submit button").first().click();
  await page
    .getByRole("region", { name: "Git progress" })
    .getByText("Committed “Ignore case in project search”", { exact: true })
    .waitFor();
  assert.equal(
    git("log", "-1", "--format=%B"),
    "Ignore case in project search\n\n- Trim the query first",
  );
  assert.equal(fake.seen.at(-1)!.body.model, "maker/large");
  assert.deepEqual(agents, []);

  // Without it the thread's provider writes again, and the key is gone.
  await open("Providers");
  await button("Remove My models").click();
  await page
    .getByRole("alertdialog", { name: "Remove My models?" })
    .getByRole("button", { name: "Remove generator" })
    .click();
  await row.waitFor({ state: "detached" });
  for (const secret of kept.values()) assert.equal(await secret.get(), null);
  await button("Threads").click();
  await provider.getByText("The thread’s provider").waitFor();
  await close();
  await Bun.write(join(root, "src/tags.ts"), "export type Tag = string;\n");
  await tip(page, "Refresh").click();
  await tip(page, "Generate commit message").click();
  await tip(page, "Stop generating").waitFor({ state: "detached" });
  await page.waitForFunction(
    () => document.querySelector<HTMLTextAreaElement>('[aria-label="Commit Message"]')?.value,
  );
  assert.deepEqual(agents, ["codex"]);
  assert(
    !(await Promise.all(answers)).some((text) => text.includes(fake.key)),
    "The key was sent back.",
  );
  assert.deepEqual(errors, []);
  console.log("Text generators passed: add, refuse, models, test, change, commit message, remove.");
} finally {
  await browser.close();
  await host.close();
  await fake.stop();
  await rm(project.profile, { recursive: true, force: true });
}
