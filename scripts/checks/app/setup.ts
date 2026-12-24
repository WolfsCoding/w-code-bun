// Run after build:web. A new profile opens on the setup page, which follows the agents as they
// are installed and signed in, adds a first project and never comes back by itself.
// WCB_SETUP_SHOTS=<folder> also saves screenshots.
import { strict as assert } from "node:assert";
import { mkdir, mkdtemp, realpath, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "../../../packages/host";
import type { AgentStatus } from "../../../packages/protocol";
import { fixture } from "../../fixtures/fixture";
import { choose } from "../../fixtures/ui";

const profile = await realpath(await mkdtemp(join(tmpdir(), "wcb-setup-demo-")));
const root = join(profile, "orbit");
await mkdir(root);
await Bun.write(join(root, "README.md"), "# Orbit\n");
let status: Record<"codex" | "claude", AgentStatus> = {
  codex: { installed: false },
  claude: { installed: true, signedIn: false },
};
const options = {
  database: join(profile, "state.sqlite"),
  assets: resolve("dist"),
  terminal: true,
  // With its own runner the host never starts a real CLI.
  run: async () => {},
  agentStatus: async () => status,
};
let host = startHost(options);
const browser = await chromium.launch();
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
  await agent("Claude Code").getByText("Installed, not signed in").waitFor();
  await agent("Claude Code")
    .getByRole("button", { name: /^Copy command/ })
    .click();
  await agent("Claude Code").getByText("Copied").waitFor();
  assert.equal(await page.evaluate(() => navigator.clipboard.readText()), "claude auth login");
  await setup.getByRole("button", { name: "Start without an agent" }).waitFor();
  await shot("setup-needs-agents");

  // The page checks again when the user comes back from a terminal.
  status = { ...status, claude: { installed: true, signedIn: true } };
  await page.evaluate(() => dispatchEvent(new Event("focus")));
  await agent("Claude Code").getByText("Installed and signed in").waitFor();
  await setup.getByText("1 agent ready.").waitFor();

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
  const before = startHost({ ...used, assets: resolve("dist"), run: options.run });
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
} finally {
  await browser.close();
  await host.close();
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 });
}
