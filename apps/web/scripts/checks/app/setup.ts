// Run after build:web. A new profile opens on the setup page, which follows the agents as they
// are installed and signed in, adds a first project and never comes back by itself. Installers and
// CLIs are fakes in an empty home folder, and the PATH has no CLI of this computer.
// WCB_SETUP_SHOTS=<folder> also saves screenshots.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { choose } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const profile = await realpath(await mkdtemp(join(tmpdir(), "wcb-setup-demo-")));
const root = join(profile, "orbit");
await mkdir(root);
await Bun.write(join(root, "README.md"), "# Orbit\n");
const home = join(profile, "home");
await mkdir(home);
const browser = await chromium.launch();
withoutClis(home);
const source = fakeSource();
const options = {
  database: join(profile, "state.sqlite"),
  assets: repoPath("dist"),
  terminal: true,
  cliSource: source.redirect,
};
let host = startHost(options);
const shots = process.env.WCB_SETUP_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
try {
  const context = await browser.newContext({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
    permissions: ["clipboard-read", "clipboard-write"],
  });
  const page = await context.newPage();
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const setup = page.getByRole("region", { name: "Welcome" });
  const agent = (name: string) => setup.getByRole("listitem", { name, exact: true });

  await page.goto(host.url);
  await agent("Codex").getByText("Not installed").waitFor();
  await agent("Claude Code").getByText("Not installed").waitFor();
  await agent("Antigravity").getByText("Turned off").waitFor();
  await setup.getByRole("button", { name: "Start without an agent" }).waitFor();
  // The page shows what a button runs, for a terminal too.
  await agent("Claude Code")
    .getByRole("button", { name: /^Copy command/ })
    .click();
  await agent("Claude Code").getByText("Copied").waitFor();
  assert.match(await page.evaluate(() => navigator.clipboard.readText()), /claude\.ai\/install/);
  await shot("setup-needs-agents");

  // One click installs an agent and goes on to its sign-in, which asks for a code.
  await agent("Claude Code").getByRole("button", { name: "Set up" }).click();
  const code = agent("Claude Code").getByRole("textbox", { name: "Reply to the command" });
  await code.waitFor();
  await agent("Claude Code")
    .getByRole("link", { name: "https://claude.ai/oauth/authorize?code=true" })
    .waitFor();
  assert.ok(await agent("Codex").getByRole("button", { name: "Set up" }).isDisabled());
  await shot("setup-sign-in");
  await code.fill("bad code");
  await code.press("Enter");
  await agent("Claude Code").getByText("It ended with code 1.").waitFor();
  await agent("Claude Code").getByText("Installed, not signed in").waitFor();
  // The other ways to sign in are there too.
  await agent("Claude Code").getByRole("button", { name: "Sign in with SSO" }).waitFor();
  await shot("setup-failed");
  await page.setViewportSize({ width: 420, height: 900 });
  await page.evaluate(() => document.querySelector(".workbench")!.setAttribute("data-theme", "light"));
  await shot("setup-narrow-light");
  await page.setViewportSize({ width: 1450, height: 900 });
  await agent("Claude Code").getByRole("button", { name: "Sign in", exact: true }).click();
  await code.fill("good code");
  await code.press("Enter");
  await agent("Claude Code").getByText("Installed and signed in").waitFor();
  await setup.getByText("1 agent ready.").waitFor();

  // An agent that is off is turned on first. Its CLI cannot be asked about the sign-in.
  await agent("Antigravity").getByRole("button", { name: "Turn on" }).click();
  await agent("Antigravity").getByRole("button", { name: "Set up" }).click();
  const google = agent("Antigravity").getByRole("textbox", { name: "Reply to the command" });
  await google.waitFor();
  await agent("Antigravity").getByRole("button", { name: "Stop" }).click();
  await agent("Antigravity").getByText("Stopped.").waitFor();
  await agent("Antigravity").getByText("Its sign-in could not be checked").waitFor();
  await agent("Antigravity").getByRole("button", { name: "Sign in", exact: true }).click();
  await google.fill("good code");
  await google.press("Enter");
  await agent("Antigravity").getByText("Installed and signed in").waitFor();
  await setup.getByText("2 agents ready.").waitFor();

  // The page checks again when the user comes back from a terminal.
  await fakeProgram(join(home, ".local", "bin"), "codex", "codex", "account");
  await fakeProgram(join(home, "Programs", "OpenAI", "Codex", "bin"), "codex", "codex", "account");
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await agent("Codex")
    .getByText(/^Installed/)
    .waitFor();

  // Shortcuts of the workbench behind the page do nothing.
  await page.keyboard.press("Control+,");
  assert.equal(await page.getByRole("dialog").count(), 0);

  await setup.getByRole("button", { name: "Add project…" }).click();
  const dialog = page.getByRole("dialog");
  await dialog.locator("input").fill(root);
  await dialog.locator("input").press("Enter");
  await setup.getByRole("listitem", { name: "orbit" }).waitFor();
  await shot("setup-ready");
  await setup.getByRole("button", { name: "Start", exact: true }).click();
  await setup.waitFor({ state: "detached" });
  await page.getByText("orbit").first().waitFor();
  await shot("setup-started");

  // Settings opens it again, on top of the open workbench.
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "About", exact: true }).click();
  await settings.locator("#pref-setup").getByRole("button", { name: "Open" }).click();
  await agent("Codex").waitFor();
  await choose(setup.getByRole("combobox", { name: "Language" }), "de");
  await page.locator("html[lang=de]").waitFor();
  await page.locator(".setup h1").getByText("Alles bereit.").waitFor();
  await shot("setup-german");
  await page.locator(".setup footer button").click();

  // The language and the finished setup are remembered.
  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  await page.locator(".titlebar, header").first().waitFor();
  await page.locator("html[lang=de]").waitFor();
  assert.equal(await page.locator(".setup").count(), 0);

  // A profile from before the setup page opens on its projects.
  const used = await fixture();
  const before = startHost({ ...used, assets: repoPath("dist"), run: async () => {} });
  try {
    await page.goto(before.url);
    await page.locator(".we-input").first().waitFor();
    assert.equal(await page.locator(".setup").count(), 0);
  } finally {
    await before.close();
    await rm(used.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
  }
  assert.deepEqual(errors, []);
  console.log("Setup page works.");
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
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
