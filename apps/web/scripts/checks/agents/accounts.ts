import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import type { SecretStore } from "@w-code/connect/secrets";
import { startHost, type HostOptions } from "@w-code/server";
import type { State } from "@w-code/contracts";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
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
  const row = (name: string) => settings().locator(".pref-provider").filter({ hasText: name });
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
  await button("Add account…").click();
  const add = dialog("Add account");
  await choose(add.getByRole("combobox", { name: "Provider" }), "claude");
  await add.getByLabel("Name", { exact: true }).fill("Work");
  await add.getByLabel("Launch arguments, one per line").fill("--dangerously-skip-permissions");
  await add.getByRole("button", { name: "Add account" }).click();
  await add.getByText("W Code Bun can't pass on --dangerously-skip-permissions.").waitFor();
  await shot("01-refused-argument");
  await add.getByLabel("Launch arguments, one per line").fill("--fallback-model\nwork-model");
  await add.getByLabel("Program").fill(nextClaude);
  await add.getByText("W Code Bun can't check this program.").waitFor();
  await add.getByRole("button", { name: "Add variable" }).click();
  await add.getByLabel("Name of variable 1").fill("GATEWAY_KEY");
  await add.getByLabel("Value of variable 1").fill(SECRET);
  await add.getByText("every command it runs can read these").waitFor();
  await shot("02-add-account");
  await add.getByRole("button", { name: "Add account" }).click();
  await add.waitFor({ state: "detached" });
  await row("Work").getByText("CLI detected").waitFor();
  assert.match(await row("Work").innerText(), /2 arguments · 1 variable/);
  assert.deepEqual([...secrets.values()], [SECRET]);
  await shot("03-providers");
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
  await shot("07-light-providers");
  await settings().getByRole("switch", { name: "Use Work" }).click();
  await row("Work").getByText("Off. No thread can use it.").waitFor();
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
  await tip(settings(), "Remove Work").click();
  const confirm = page.getByRole("alertdialog", { name: "Remove Work?" });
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
    "Accounts passed: a refused argument, a second account with a program, an argument and a secret, its models, a thread on it, both limits, a restart, turning it off, removing it and going on with Codex.",
  );
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
