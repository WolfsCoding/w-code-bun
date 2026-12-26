// Run after build:web. What the message box says when the agent's CLI is missing, signed out or
// outdated, and the button that fixes it. Fake CLIs and a local server for installers, with an
// empty home folder, so the CLIs and sign-ins of this computer are never touched. Screenshots go to
// the folder given, or artifacts/provider-notice.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { findCli } from "@w-code/agents";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { inLight, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const project = await fixture();
const shots = resolve(process.argv[2] ?? "artifacts/provider-notice");
await mkdir(shots, { recursive: true });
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
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(10_000);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const notice = chat.locator(".chat-provider");
  const button = (name: string) => notice.getByRole("button", { name, exact: true });
  const dialog = page.getByRole("dialog", { name: "Claude Code CLI" });
  const action = (name: string) => dialog.getByRole("button", { name, exact: true });
  const input = page.getByLabel("Message agent");
  async function shot(name: string) {
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function useClaude() {
    await tip(page, "Select agent and model").click();
    const picker = page.getByRole("dialog", { name: "Choose model" });
    await picker
      .getByRole("toolbar", { name: "Providers" })
      .getByRole("button", { name: "Claude Code", exact: true })
      .click();
    await picker.getByRole("option").first().click();
    await page.keyboard.press("Escape");
  }

  // Missing: nothing can be sent, and Install opens the dialog with the exact command.
  await notice.getByText("Codex is not installed").waitFor();
  await tip(page, "New Thread").first().click();
  await notice.getByText("Codex is not installed").waitFor();
  await shot("missing");
  await fakeProgram(join(home, ".local/bin"), "claude", "claude", "account");
  assert(findCli("claude"));
  // Back from a terminal, the page looks again by itself.
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await useClaude();

  // Signed out: it can be dismissed and does not block, as a key in the environment works too.
  await notice.getByText("Claude Code is not signed in").waitFor();
  await shot("signed-out");
  await button("Sign in…").click();
  await action("Sign in with a Claude subscription").click();
  await dialog.getByLabel("Reply to the command").fill("good-code-123");
  await dialog.getByRole("button", { name: "Send" }).click();
  await dialog.getByText("Done.").waitFor();
  await action("Close").click();
  await notice.waitFor({ state: "detached" });

  // A newer version alone is no news here. After a failed turn it may be the reason.
  await input.fill("Fail this once");
  await input.press("Enter");
  await chat.getByText("The gateway refused", { exact: false }).waitFor();
  await notice.getByText("Claude Code 1.0.0 is outdated").waitFor();
  await shot("outdated");
  await inLight(page, host.url, () => shot("outdated-narrow"));
  await button("Update…").click();
  await action("Update Claude Code to 2.0.0").click();
  await dialog.getByText("Done.").waitFor();
  await action("Close").click();
  await notice.waitFor({ state: "detached" });
  await input.fill("Work on it");
  await input.press("Enter");
  await chat.locator(".answer").filter({ hasText: "home " }).waitFor();
  assert.equal(await notice.count(), 0);

  assert.deepEqual(errors, []);
  console.log("The message box named a missing, a signed-out and an outdated CLI and fixed each one.");
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
