// Run after build:web. A policy from a temporary file locks settings, leaves out an agent, caps the
// permission mode and turns off W Connect and updates, and every place that offers them says so.
// WCB_POLICY_SHOTS=<folder> also saves screenshots.
import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium, type Locator } from "playwright";
import { startHost } from "@w-code/server";
import { readPolicy } from "@w-code/policy/read";
import { fixture } from "@w-code/testing/fixture";
import { repoPath } from "@w-code/testing/repo";

const used = await fixture();
const file = join(used.profile, "policy.json");
await Bun.write(
  file,
  JSON.stringify({
    schemaVersion: 1,
    organization: "Orbit Labs",
    supportUrl: "https://it.example.com/w-code",
    settings: {
      projectGrouping: { value: false, locked: true },
      workingSection: { value: false, locked: false },
      chatFontSize: { value: 15, locked: true },
      mode: { value: "dark", locked: true },
      darkTheme: { value: "midnight", locked: true },
      claudeModel: { value: "opus", locked: true },
    },
    limits: {
      maxAccess: "auto-accept-edits",
      providers: ["claude"],
      connect: false,
      updates: false,
    },
  }),
);
const policy = readPolicy({ file });
const options = { assets: repoPath("dist"), policy, run: async () => {} };
const host = startHost({ ...used, ...options });
const fresh = startHost({ database: join(used.profile, "fresh.sqlite"), ...options });
const browser = await chromium.launch();
const shots = process.env.WCB_POLICY_SHOTS;
if (shots) await mkdir(shots, { recursive: true });
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "light" });
  page.setDefaultTimeout(6000);
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  const shot = async (name: string) => {
    if (!shots) return;
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  const settings = page.getByRole("dialog", { name: "Settings" });
  const open = async (name: string) => {
    await settings.getByRole("button", { name, exact: true }).click();
    await shot(name.toLowerCase().replaceAll(" ", "-"));
  };

  await page.goto(host.url);
  await page.locator(".composer").first().waitFor();
  await shot("thread");
  await page.getByText("Codex: Orbit Labs does not allow this.").waitFor();

  await page.keyboard.press("Control+,");
  await settings.getByText("This computer is managed by Orbit Labs.").waitFor();
  assert.equal(
    await settings.getByRole("link", { name: "Get help" }).getAttribute("href"),
    "https://it.example.com/w-code",
  );
  const row = (key: string) => settings.locator("#pref-" + key);
  const held = (control: Locator) => control.evaluate((node) => !!node.closest("[inert]"));
  const managed = (key: string) => row(key).getByText("Managed by Orbit Labs");

  // A locked setting shows its value and cannot be reached. A default can be changed and reset.
  await open("General");
  await managed("projectGrouping").waitFor();
  const grouping = row("projectGrouping").getByRole("switch");
  assert.ok(await held(grouping));
  assert.equal(await grouping.getAttribute("aria-checked"), "false");
  const working = row("workingSection").getByRole("switch");
  assert.equal(await working.getAttribute("aria-checked"), "false");
  assert.equal(await settings.getByRole("button", { name: "Restore defaults" }).isEnabled(), false);
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await working.click();
  await saved;
  await row("workingSection").getByRole("button", { name: "Reset Working section" }).click();
  assert.equal(await working.getAttribute("aria-checked"), "false");

  await open("Appearance");
  assert.equal(await page.evaluate(() => matchMedia("(prefers-color-scheme: light)").matches), true);
  await managed("mode").waitFor();
  for (const name of ["System", "Light", "Dark"])
    assert.ok(await row("mode").getByRole("button", { name, exact: true }).isDisabled());

  await open("Providers");
  await settings
    .getByRole("region", { name: "Codex" })
    .getByText("Orbit Labs does not allow this.")
    .waitFor();
  assert.equal(await settings.getByRole("switch", { name: "Enable Codex" }).count(), 0);
  assert.ok(await held(row("codexModel").locator("input")));
  await settings.getByRole("navigation", { name: "Providers" }).getByText("Claude Code").click();
  assert.ok(await held(row("claudeModel").locator("input")));
  await managed("claudeModel").waitFor();

  await open("Threads");
  await row("defaultAccess").getByRole("combobox").click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), [
    "Supervised",
    "Auto-accept edits",
  ]);
  await page.keyboard.press("Escape");

  await open("Scheduled tasks");
  await settings.getByRole("button", { name: "Add task", exact: true }).click();
  const task = page.getByRole("dialog", { name: "Add scheduled task" });
  await task.getByLabel("Permission mode", { exact: true }).click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), [
    "Supervised",
    "Auto-accept edits",
  ]);
  await page.keyboard.press("Escape");
  await task.getByLabel("Provider", { exact: true }).click();
  assert.equal(await page.getByRole("option").count(), 1);
  await page.keyboard.press("Escape");
  await task.getByRole("button", { name: "Cancel" }).click();

  await open("About");
  await managed("update").waitFor();
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });

  // A thread from before the policy keeps its agent and mode, and says why it cannot go on.
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await page.getByRole("button", { name: /GPT-6.3 Astra/ }).click();
  await picker.getByRole("button", { name: "Codex: Orbit Labs does not allow this." }).waitFor();
  await picker.getByRole("button", { name: "Permissions: Full access" }).click();
  const modes = picker.getByRole("menu", { name: "Permissions" });
  const full = modes.getByRole("menuitemradio", { name: "Full access" });
  assert.equal(await full.getAttribute("aria-disabled"), "true");
  await shot("permissions");
  await modes.getByRole("menuitemradio", { name: "Supervised" }).click();
  await picker.getByRole("button", { name: "Permissions: Supervised" }).click();
  await full.click({ force: true });
  await page.keyboard.press("Escape");
  await picker.getByRole("button", { name: "Permissions: Supervised" }).waitFor();
  await page.keyboard.press("Escape");

  await page.keyboard.press("Control+k");
  const command = page.getByRole("combobox", { name: "Type a command", exact: true });
  await command.fill("W Connect");
  await command.press("Enter");
  await page.getByText("Orbit Labs does not allow this.", { exact: true }).waitFor();
  await shot("connect");

  // The setup page offers only the agents that can run.
  await page.goto(fresh.url);
  const setup = page.getByRole("region", { name: "Welcome" });
  await setup.getByRole("listitem", { name: "Claude Code" }).waitFor();
  assert.equal(await setup.getByRole("listitem", { name: "Codex" }).count(), 0);
  await shot("setup");
  assert.deepEqual(errors, []);
  console.log("Locked settings, limits and the pages that show them passed.");
} finally {
  await browser.close();
  await host.close();
  await fresh.close();
  await rm(used.profile, { recursive: true, force: true, maxRetries: 4, retryDelay: 200 });
}
