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
  const row = (name: string) => settings.locator(".pref-provider").filter({ hasText: name });
  const dialog = page.getByRole("dialog", { name: "Claude Code CLI" });
  const action = (name: string) => dialog.getByRole("button", { name, exact: true });
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  async function providers() {
    await tip(page, "Settings").click();
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
  }
  const open = (label: string) =>
    row("Claude Code")
      .getByRole("button", { name: `${label} Claude Code`, exact: true })
      .click();
  const scripts = () => source.asked.filter((path) => path.includes("install"));

  // The exact command and its source are on screen before anything is downloaded.
  await providers();
  await row("Codex").getByText("CLI not found").waitFor();
  await open("Install…");
  await dialog.getByText(/^From http.*install\.(ps1|sh)$/).waitFor();
  assert.match(await dialog.locator("code").innerText(), /install\.(ps1|sh)/);
  await shot("01-install");
  assert.deepEqual(scripts(), []);
  await action("Install Claude Code").click();
  await dialog.getByText("Installing claude").waitFor();
  await dialog.getByText("Done.").waitFor();
  assert.equal(scripts().length, 1);
  await action("Close").click();
  await row("Claude Code").getByText("1.0.0 · Not signed in · 2.0.0 is available").waitFor();
  await shot("02-installed");

  // Signing in: a link to open, and a code to paste that never comes back.
  await open("Sign in…");
  await action("Sign in with a Claude subscription").click();
  await dialog.getByRole("link", { name: /^https:\/\/claude\.ai\/oauth/ }).waitFor();
  await shot("03-sign-in");
  // Closing the dialog leaves the command running. Another look finds it again.
  await action("Close").click();
  await open("Sign in…");
  await dialog.getByRole("link", { name: /^https:\/\/claude\.ai\/oauth/ }).waitFor();
  await dialog.getByLabel("Reply to the command").fill("good-code-123");
  await dialog.getByRole("button", { name: "Send" }).click();
  await dialog.getByText("Done.").waitFor();
  assert.doesNotMatch(await dialog.innerText(), /good-code/);
  await action("Sign out").waitFor();
  await shot("04-signed-in");
  await action("Close").click();
  await row("Claude Code").getByText("Signed in as sam@example.com").waitFor();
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
  await open("Update…");
  await action("Update Claude Code to 2.0.0").click();
  await dialog.getByText("Stop the running threads of Claude Code first.").waitFor();
  await shot("05-update-refused");
  await action("Close").click();
  await page.keyboard.press("Escape");
  await tip(page, "Stop agent").first().click();
  await tip(page, "Stop agent").first().waitFor({ state: "detached" });
  await providers();
  await open("Update…");
  await action("Update Claude Code to 2.0.0").click();
  await dialog.getByText("Downloading 100%").waitFor();
  await dialog.getByText("Done.").waitFor();
  await shot("06-updated");
  await action("Close").click();
  await row("Claude Code").getByText("2.0.0 · Signed in as sam@example.com").waitFor();
  await shot("07-providers");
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
