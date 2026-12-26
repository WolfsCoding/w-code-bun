import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import type { SecretStore } from "@w-code/connect/secrets";
import { startHost, type HostOptions } from "@w-code/server";
import type { State } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The real host starts fake CLIs, found on the PATH and by a full path. They
// tell which folder, variables and arguments they got. Secrets stay in memory, and the folders of
// the real CLIs are never read.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const tools = join(project.profile, "tools");
await fakeProgram(tools, "claude", "claude", "account");
await fakeProgram(tools, "codex", "codex", "account");
const nextClaude = await fakeProgram(join(project.profile, "my tools"), "next", "claude", "account");
process.env.PATH = tools + delimiter + process.env.PATH;
process.env.CLAUDE_CONFIG_DIR = join(project.profile, "claude-home");
process.env.CODEX_HOME = join(project.profile, "codex-home");

const secrets = new Map<string, string>();
const mcpSecrets = (key: string): SecretStore => ({
  get: async () => secrets.get(key) ?? null,
  set: async (value) => void secrets.set(key, value),
  delete: async () => void secrets.delete(key),
});
const options: HostOptions = {
  ...project,
  assets: repoPath("dist"),
  mcpSecrets,
  prices: async () => ({}),
};
let host = startHost(options);
const browser = await chromium.launch();
const SECRET = "gateway-secret-value";
const sent: string[] = [];
const errors: string[] = [];
async function open(colorScheme: "dark" | "light" = "dark") {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  page.on("response", (response) => {
    if (response.url().includes("/api/"))
      void response.text().then(
        (text) => sent.push(text),
        () => {},
      );
  });
  await page.goto(host.url);
  return page;
}
try {
  let page = await open();
  const settings = () => page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings().getByRole("button", { name, exact: true });
  const dialog = (name: string) => page.getByRole("dialog", { name, exact: true });
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  async function providers() {
    await tip(page, "Settings").click();
    await button("Providers").click();
  }
  const row = (name: string) =>
    settings()
      .getByRole("navigation", { name: "Providers", exact: true })
      .getByRole("button")
      .filter({ hasText: name });
  const editor = (name: string) => settings().getByRole("region", { name, exact: true });
  const trigger = () => tip(page, "Select agent and model");
  const picker = () => page.getByRole("dialog", { name: "Choose model" });
  const rail = (name: string) =>
    picker().getByRole("toolbar", { name: "Providers" }).getByRole("button", { name, exact: true });
  const option = (name: string) => picker().getByRole("option").filter({ hasText: name });
  const input = () => page.getByLabel("Message agent");
  const log = () => page.getByRole("log", { name: "Conversation" });
  async function send(text: string) {
    await input().fill(text);
    await input().press("Enter");
  }

  // A second Claude account, with its own program, argument, variable and secret.
  await providers();
  await button("Add provider").click();
  const add = dialog("Add provider");
  const finish = () => add.getByRole("button", { name: "Add provider" }).click();
  await add.getByRole("radio", { name: "Claude Code" }).check({ force: true });
  await shot("01-add-provider");
  await add.getByRole("button", { name: "Next" }).click();
  const label = add.getByLabel("Name", { exact: true });
  assert.equal(await label.inputValue(), "Claude Code 2");
  await label.fill("");
  await finish();
  await add.getByText("Enter a name for this account.").waitFor();
  await label.fill("Work");
  await add.getByRole("button", { name: "Add accent color for Work" }).click();
  await page.getByLabel("Custom hex accent color").fill("#ec4899");
  await page.keyboard.press("Enter");
  await add.getByRole("button", { name: "Change accent color for Work" }).waitFor();
  await shot("01-details");
  const advanced = add.getByRole("button", { name: "Advanced" });
  await advanced.click();
  await add.getByLabel("Launch arguments").fill("--dangerously-skip-permissions");
  await advanced.click();
  // The fold opens by itself when what is wrong is inside it.
  await finish();
  await add.getByText("W Code Bun can't pass on --dangerously-skip-permissions.").waitFor();
  await shot("01-refused-argument");
  await add.getByLabel("Launch arguments").fill("--fallback-model 'work-model'");
  await add.getByLabel("Command").fill(nextClaude);
  await add.getByLabel("Command").blur();
  await add.getByText("Permission modes only hold for the real Claude Code.").waitFor();
  await finish();
  await add.waitFor({ state: "detached" });

  // The new account is open, with everything else about it.
  const work = editor("Work");
  await row("Work").getByText("Not signed in").waitFor();
  const badge = row("Work").getByText("WO", { exact: true });
  assert.equal(
    await badge.evaluate((node) => getComputedStyle(node).backgroundColor),
    "rgb(236, 72, 153)",
  );
  await work.getByRole("button", { name: "Add variable" }).click();
  await work.getByLabel("Environment variable name 1").fill("GATEWAY_KEY");
  await work.getByLabel("Environment variable value 1").fill("short");
  await work.getByLabel("Environment variable value 1").blur();
  await work.getByText("A secret needs at least 8 characters.").waitFor();
  await work.getByLabel("Environment variable value 1").fill(SECRET);
  await work.getByText("the commands it runs can read them all").waitFor();
  await shot("02-variable");
  await work.getByLabel("Environment variable value 1").blur();
  await work.getByPlaceholder("••••••••").waitFor();
  assert.deepEqual([...secrets.values()], [SECRET]);
  await shot("03-providers");

  // A name in use is refused. Leaving a field and clicking a switch in one go keeps both changes.
  await row("Codex").click();
  const codex = editor("Codex");
  await codex.getByLabel("Display name").fill("Work");
  await codex.getByLabel("Command").click();
  await codex.getByText("Another account already has this name.").waitFor();
  await codex.getByLabel("Display name").fill("Home Codex");
  await settings().getByRole("switch", { name: "Enable Codex" }).click();
  await row("Home Codex").getByText("Off", { exact: true }).waitFor();
  await settings().getByRole("switch", { name: "Enable Home Codex" }).click();
  await settings().getByRole("switch", { name: "Enable Home Codex", checked: true }).waitFor();
  const actions = (name: string) => button("More actions for " + name);
  await actions("Home Codex").click();
  await page.getByRole("menuitem", { name: "Reset to defaults" }).click();
  await page
    .getByRole("alertdialog", { name: "Reset the Home Codex provider to its defaults?" })
    .getByRole("button", { name: "Reset" })
    .click();
  await codex.waitFor();
  assert.equal(await actions("Codex").count(), 0);
  await page.keyboard.press("Escape");

  // The picker lists the account's own models, and a new thread runs on it.
  await tip(page, "New Thread").first().click();
  await trigger().click();
  await rail("Claude Code").click();
  await option("Home Model").waitFor();
  await rail("Work").click();
  await option("Work Model").click();
  await shot("04-picker");
  await page.keyboard.press("Escape");
  await page.locator("button.model", { hasText: "WorkWork Model" }).waitFor();
  await send("Which account is this?");
  await log().getByText("gateway undefined, key").waitFor();
  const said = await log().innerText();
  assert.match(said, /home \S*accounts\S+/);
  assert.match(said, /--fallback-model work-model/);
  assert.doesNotMatch(said, /gateway-secret/);
  await shot("05-thread");

  // Usage pools both accounts and names each one's window.
  await page
    .getByRole("button", { name: /^Usage/ })
    .first()
    .click();
  const usage = page.getByRole("dialog", { name: "Usage" });
  await usage
    .getByRole("tab", { name: "Limits" })
    .click()
    .catch(() => {});
  await tip(usage, "Refresh limits").click();
  const pool = usage.getByRole("region", { name: "Claude Code limits" });
  await pool
    .getByRole("button", { name: /^Work, .*: 20% left/ })
    .first()
    .waitFor();
  await pool
    .getByRole("button", { name: /^Claude Code, .*: 90% left/ })
    .first()
    .waitFor();
  await shot("06-limits");
  await page.keyboard.press("Escape");

  // A restart keeps the thread on its account. Turned off, the thread waits and says why.
  await page.close();
  await host.close();
  host = startHost(options);
  page = await open("light");
  await page.locator("button.model", { hasText: "WorkWork Model" }).waitFor();
  await providers();
  await row("Work").click();
  await shot("07-light-providers");
  await settings().getByRole("switch", { name: "Enable Work" }).click();
  await row("Work").getByText("Off", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  await page.getByText("Work is turned off.").waitFor();
  assert.equal(
    await tip(page, "Send")
      .isDisabled()
      .catch(() => true),
    true,
  );
  await shot("08-off");

  // Removing it deletes the secret. The thread keeps its messages and asks for another account.
  await providers();
  await row("Work").click();
  await actions("Work").click();
  await page.getByRole("menuitem", { name: "Remove provider" }).click();
  const confirm = page.getByRole("alertdialog", { name: "Remove the Work provider?" });
  await confirm.getByRole("button", { name: "Remove account" }).click();
  await row("Work").waitFor({ state: "detached" });
  assert.equal(secrets.size, 0);
  await page.keyboard.press("Escape");
  await page.getByText("The account of this thread was removed.").waitFor();
  await trigger().click();
  await rail("Codex").click();
  await option("GPT-6.3 Astra").click();
  await page.keyboard.press("Escape");
  await send("And now?");
  await log()
    .getByText(/home \S*codex-home/)
    .waitFor();
  await shot("09-other-account");

  assert.ok(!sent.some((text) => text.includes(SECRET)), "the host sent the secret back");
  assert.deepEqual(errors, []);
  console.log(
    "Accounts passed: a refused argument, a second account with a color, a program, an argument and a secret, a changed and reset first one, its models, a thread on it, both limits, a restart, turning it off, removing it and going on with Codex.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
