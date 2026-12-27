import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Installs, signs in to and updates fake CLIs with the real commands. The
// installers and version numbers come from a local server, and the home folder is an empty one, so
// the CLIs and sign-ins of this computer are never touched.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
await mkdir(home);
// Playwright finds its browser through the home folder.
const browser = await chromium.launch();
withoutClis(home);
process.env.FAKE_CLI_VERSION = join(home, "version");
const source = fakeSource();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  prices: async () => ({}),
  cliSource: source.redirect,
});
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1550, height: 900 },
    colorScheme: "dark",
  });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10000);
  await page.goto(host.url);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const row = (name: string) =>
    settings
      .getByRole("navigation", { name: "Providers", exact: true })
      .getByRole("button")
      .filter({ hasText: name });
  const claude = settings.getByRole("region", { name: "Claude Code", exact: true });
  const action = (name: string) => claude.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  async function providers() {
    await tip(page, "Settings").click();
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await row("Claude Code").click();
  }
  const scripts = () => source.asked.filter((path) => path.includes("install"));

  // The exact command and its source are on screen before anything is downloaded.
  await providers();
  await row("Codex").getByText("Not installed").waitFor();
  await claude.getByText(/this command from http.*install\.(ps1|sh)/).waitFor();
  assert.match(await claude.locator("code").innerText(), /install\.(ps1|sh)/);
  await shot("01-install");
  assert.deepEqual(scripts(), []);
  await action("Install Claude Code").click();
  await claude.getByText("Installing claude").waitFor();
  await claude.getByText("Done.").waitFor();
  assert.equal(scripts().length, 1);
  await row("Claude Code").getByText("Not signed in").waitFor();
  await claude.getByText("v1.0.0 → v2.0.0").waitFor();
  await shot("02-installed");

  // Signing in: a link to open, and a code to paste that never comes back.
  await action("Sign in").click();
  await page.getByRole("menuitem", { name: "Sign in with a Claude subscription" }).click();
  await claude.getByRole("link", { name: /^https:\/\/claude\.ai\/oauth/ }).waitFor();
  await shot("03-sign-in");
  // Closing Settings leaves the command running, and it shows under its own account only.
  await page.keyboard.press("Escape");
  await providers();
  await claude.getByRole("link", { name: /^https:\/\/claude\.ai\/oauth/ }).waitFor();
  await row("Codex").click();
  assert.equal(await settings.locator(".cli-run").count(), 0);
  await row("Claude Code").click();
  await claude.getByLabel("Reply to the command").fill("good-code-123");
  await claude.getByRole("button", { name: "Send" }).click();
  await claude.getByText("Done.").waitFor();
  assert.doesNotMatch(await claude.innerText(), /good-code/);
  await action("Manage").click();
  await page.getByRole("menuitem", { name: "Sign out" }).waitFor();
  await shot("04-signed-in");
  await page.keyboard.press("Escape");
  await action("Toggle account email visibility").first().click();
  await claude.getByText("sam@example.com").waitFor();
  await page.keyboard.press("Escape");

  // No update while a thread works. It says what to do, and goes on once the thread stopped.
  await tip(page, "New Thread").first().click();
  await tip(page, "Select agent and model").click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await picker
    .getByRole("toolbar", { name: "Providers" })
    .getByRole("button", { name: "Claude Code", exact: true })
    .click();
  await picker.getByRole("option").filter({ hasText: "Home Model" }).click();
  await page.keyboard.press("Escape");
  await page.getByLabel("Message agent").fill("Take your time");
  await page.getByLabel("Message agent").press("Enter");
  await tip(page, "Stop agent").first().waitFor();
  await providers();
  await action("Update now").click();
  await settings.getByText("Stop the running threads of Claude Code first.").waitFor();
  await shot("05-update-refused");
  await page.keyboard.press("Escape");
  await tip(page, "Stop agent").first().click();
  await tip(page, "Stop agent").first().waitFor({ state: "detached" });
  await providers();
  await settings.getByRole("button", { name: "Update all", exact: true }).click();
  await claude.getByText("Downloading 100%").waitFor();
  await claude.getByText("Done.").waitFor();
  await shot("06-updated");
  await row("Claude Code").getByText("v2.0.0", { exact: true }).waitFor();
  await shot("07-providers");

  const usage = claude.getByRole("switch", { name: "Show Claude Code in Usage" });
  await usage.click();
  await claude.getByRole("switch", { name: "Show Claude Code in Usage", checked: false }).waitFor();
  await settings.getByRole("button", { name: "Refresh provider status" }).click();
  await settings.getByRole("button", { name: "Refresh provider status", disabled: false }).waitFor();
  assert.equal(await usage.getAttribute("aria-checked"), "false");

  await settings.getByLabel("Project scope", { exact: true }).click();
  await page.locator('[role="option"][data-value]:not([data-value="device"])').first().click();
  await row("Claude Code").click();
  await claude.getByRole("switch", { name: "Enable Claude Code" }).click();
  await row("Claude Code").getByText("Off", { exact: true }).waitFor();
  await shot("08-project");
  await claude.getByRole("button", { name: "Reset Claude Code enablement to default" }).click();
  await claude.getByRole("switch", { name: "Enable Claude Code", checked: true }).waitFor();

  await settings.getByRole("button", { name: "Add provider", exact: true }).click();
  const add = page.getByRole("dialog", { name: "Add provider", exact: true });
  await add.getByText("Codex", { exact: true }).click();
  await add.getByRole("button", { name: "Next" }).click();
  await add.getByText("ChatGPT account", { exact: true }).click();
  await add.getByLabel("Name", { exact: true }).fill("Private Codex");
  await add.getByRole("button", { name: "Advanced" }).click();
  await add.getByLabel("Instance ID", { exact: true }).fill("private-codex");
  await shot("09-managed");
  await add.getByRole("button", { name: "Add provider", exact: true }).click();
  await settings.locator("#pref-account-private-codex").waitFor();
  await settings.getByText("bun add --exact --trust @openai/codex@2.0.0", { exact: true }).waitFor();
  await shot("10-managed-install");
  const managed = settings.getByRole("region", { name: "Private Codex", exact: true });
  await managed.getByRole("button", { name: "Install Codex" }).click();
  await managed.getByText("Done.").waitFor();
  await managed.getByRole("button", { name: "Sign in", exact: true }).click();
  await page.getByRole("menuitem", { name: "Sign in with ChatGPT" }).click();
  await managed.getByLabel("Reply to the command").fill("good-code-456");
  await managed.getByRole("button", { name: "Send", exact: true }).click();
  await managed.getByText("Signed in.", { exact: true }).first().waitFor();
  await row("Private Codex").getByText("Signed in", { exact: true }).waitFor();
  await settings.locator("#pref-account-codex").getByText("Not installed").waitFor();
  await shot("11-managed-signed-in");
  assert.deepEqual(errors, []);
  console.log(
    "CLIs passed: the exact command before an install, a sign-in with a pasted code, an update refused while a thread ran, and the update.",
  );
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
