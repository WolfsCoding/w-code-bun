import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import type { SecretStore } from "@w-code/connect/secrets";
import { startHost, type HostOptions } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { addProvider, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The real host talks ACP to fake agents: one the user adds in Settings, and
// Kiro and fx on the PATH. The home folder is an empty one, and version numbers are local too.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
await mkdir(home);
const browser = await chromium.launch();
withoutClis(home);
const tools = join(project.profile, "tools");
await fakeProgram(tools, "codex", "codex", "account");
await fakeProgram(tools, "kiro-cli", "kiro", "account");
await fakeProgram(tools, "fx", "fx", "account");
const added = await fakeProgram(join(project.profile, "my tools"), "opencode", "acp", "account");
process.env.PATH = tools + delimiter + process.env.PATH;

const SECRET = "gateway-secret-value";
const secrets = new Map<string, string>();
const mcpSecrets = (key: string): SecretStore => ({
  get: async () => secrets.get(key) ?? null,
  set: async (value) => void secrets.set(key, value),
  delete: async () => void secrets.delete(key),
});
const source = fakeSource();
const options: HostOptions = {
  ...project,
  assets: repoPath("dist"),
  mcpSecrets,
  prices: async () => ({}),
  cliSource: source.redirect,
};
let host = startHost(options);
const errors: string[] = [];
async function open(colorScheme: "dark" | "light" = "dark") {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(host.url);
  return page;
}
try {
  let page = await open();
  const settings = () => page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings().getByRole("button", { name, exact: true });
  const row = (name: string) =>
    settings()
      .getByRole("navigation", { name: "Providers", exact: true })
      .getByRole("button")
      .filter({ hasText: name });
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  const picker = () => page.getByRole("dialog", { name: "Choose model" });
  const log = () => page.getByRole("log", { name: "Conversation" });
  async function pick(provider: string, model: string) {
    await tip(page, "Select agent and model").click();
    const rail = picker().getByRole("toolbar", { name: "Providers" });
    await rail.getByRole("button", { name: provider, exact: true }).click();
    await picker().getByRole("option").filter({ hasText: model }).click();
    await shot("picker-" + provider);
    await page.keyboard.press("Escape");
  }
  async function send(text: string) {
    await page.getByLabel("Message agent").fill(text);
    await page.getByLabel("Message agent").press("Enter");
  }
  const menu = () => page.getByRole("menu", { name: "Permissions" });
  async function modes() {
    await page.keyboard.press("Control+Shift+A");
    return Promise.all(
      (await menu().getByRole("menuitemradio").all()).map((item) => item.getAttribute("aria-label")),
    );
  }

  // The providers beyond Codex and Claude Code are off until they are wanted.
  await tip(page, "Settings").click();
  await button("Providers").click();
  await row("Codex").waitFor();
  assert.equal(await row("Kiro").count(), 0);
  await addProvider(page, "Kiro");
  await row("Kiro").getByText("Signed in", { exact: true }).waitFor();
  await addProvider(page, "fx");
  await row("fx").getByText("Not signed in").waitFor();

  // Adding an agent says that nothing holds it to a mode.
  await addProvider(page, "Gateway", async (add) => {
    await add.getByText("It decides itself what it asks you about").waitFor();
    await add.getByRole("button", { name: "Add provider" }).click();
    await add.getByText("Enter the command that starts the agent").waitFor();
    await shot("01-add-agent");
    await add.getByLabel("Command").fill(added);
    await add.getByRole("button", { name: "Add argument" }).click();
    await add.getByLabel("Argument 1", { exact: true }).fill("acp");
  });
  const gateway = settings().getByRole("region", { name: "Gateway", exact: true });
  await gateway.getByRole("button", { name: "Add variable" }).click();
  await gateway.getByLabel("Environment variable name 1").fill("GATEWAY_KEY");
  await gateway.getByLabel("Environment variable value 1").fill(SECRET);
  await gateway.getByLabel("Environment variable value 1").blur();
  await gateway.getByPlaceholder("••••••••").waitFor();
  await row("Gateway").getByText("Ready", { exact: true }).waitFor();
  await shot("02-providers");
  await page.keyboard.press("Escape");

  // A thread runs on it with its own models, asks, and goes on with its session.
  await tip(page, "New Thread").first().click();
  await pick("Gateway", "Small");
  await page.locator("button.model", { hasText: "Small" }).waitFor();
  assert.deepEqual(await modes(), ["Supervised", "Full access"]);
  await menu().getByRole("menuitemradio", { name: "Supervised" }).click();
  await tip(page, "Permissions").click();
  await menu().getByText("The agent decides what it asks about.").last().waitFor();
  await shot("03-modes");
  await page.keyboard.press("Escape");
  await send("Please change it");
  const approval = page.getByRole("group", { name: "Approval required" });
  await approval.getByText("+ right").waitFor();
  await shot("04-approval");
  await approval.getByRole("button", { name: "Approve" }).click();
  await log().getByText("Answered id-allow_once.").waitFor();
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes("load with model small"),
  );
  await send("Which session is this?");
  await log().getByText("load with model small, effort low.").waitFor();
  await saved;
  await shot("05-thread");

  // It is still there after a restart.
  await page.close();
  await host.close();
  host = startHost(options);
  page = await open("light");
  await page.locator("button.model", { hasText: "Small" }).waitFor();
  await send("And after a restart?");
  await log().getByText("load with model small, effort low.").nth(1).waitFor();
  const said = await log().innerText();
  assert.doesNotMatch(said, /gateway-secret|An answer from before/);

  // Kiro and fx are held to the thread's mode.
  await tip(page, "New Thread").first().click();
  await pick("Kiro", "Default model");
  assert.deepEqual(await modes(), ["Supervised", "Full access"]);
  await menu().getByRole("menuitemradio", { name: "Supervised" }).click();
  await send("How are you held?");
  await log().getByText("new with autopilot off.").waitFor();
  await pick("fx", "Default model");
  assert.deepEqual(await modes(), ["Supervised", "Auto", "Full access"]);
  await menu().getByRole("menuitemradio", { name: "Auto" }).click();
  await send("And you?");
  await log().getByText("new with mode code.").waitFor();
  await send("Now leave the mode");
  await log().getByText("fx left the thread's permission mode, so it was stopped.").waitFor();
  await shot("06-left-mode");

  // Usage counts every agent by its own name.
  await page
    .getByRole("button", { name: /^Usage/ })
    .first()
    .click();
  const usage = page.getByRole("dialog", { name: "Usage" });
  await usage.getByRole("button", { name: "Tokens", exact: true }).click();
  for (const name of ["ACP agent", "Kiro", "fx"])
    await usage.locator(".us-providers dt", { hasText: name }).waitFor();
  await shot("07-usage");
  await page.keyboard.press("Escape");

  // Removing the agent deletes its secret.
  await tip(page, "Settings").click();
  await button("Providers").click();
  await row("Gateway").click();
  await shot("08-light-providers");
  await button("More actions for Gateway").click();
  await page.getByRole("menuitem", { name: "Remove provider" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove the Gateway provider?" });
  await confirm.getByRole("button", { name: "Remove agent" }).click();
  await row("Gateway").waitFor({ state: "detached" });
  assert.equal(secrets.size, 0);
  assert.deepEqual(errors, []);
  console.log(
    "ACP passed: turning Kiro and fx on, adding an agent with a secret, its models, an approval, its session across a restart, the modes of Kiro and fx, a turn stopped for leaving its mode, usage and removing the agent.",
  );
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
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
