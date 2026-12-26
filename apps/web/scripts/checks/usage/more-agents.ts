// Run after build:web. Usage counts made-up histories of Antigravity, OpenCode, Grok and Pi, and
// Antigravity's limits come from the fake CLI through the real reader.
// Screenshots go to the folder given, or artifacts/more-agents.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { memorySecrets } from "@w-code/connect/secrets";
import { agentLogsAt, agentTotals } from "@w-code/agents/fixtures/agent-logs";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { repoPath } from "@w-code/testing/repo";
import { addProvider } from "@w-code/testing/ui";

const shots = resolve(process.argv[2] ?? "artifacts/more-agents");
await mkdir(shots, { recursive: true });
const project = await fixture();
const logs = await agentLogsAt(
  await realpath(project.profile),
  await realpath(project.root),
  Date.now(),
);
const browser = await chromium.launch();
// From here on the home folder is an empty one, and only the stand-in is on the PATH.
const home = join(project.profile, "home");
await mkdir(home);
withoutClis(home);
const tools = join(project.profile, "tools");
await fakeProgram(tools, "agy", "antigravity", "account");
process.env.PATH = tools + delimiter + process.env.PATH;
const source = fakeSource();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  mcpSecrets: memorySecrets,
  logs,
  prices: async () => ({}),
  cliSource: source.redirect,
});
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme: "dark" });
  await page.goto(host.url);
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const segment = (group: string, name: string) =>
    usage.getByRole("group", { name: group }).getByRole("button", { name, exact: true });
  const totalIs = (tokens: number) =>
    usage.locator('.us-total[data-tip="' + tokens.toLocaleString("en-US") + ' tokens"]').waitFor();
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function pick(name: string) {
    await usage.getByLabel("Provider", { exact: true }).click();
    await page.getByRole("option", { name, exact: true }).click();
  }

  // Antigravity is off until it is wanted.
  await page.locator(".threadbar").waitFor();
  await page.keyboard.press("Control+,");
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
  await addProvider(page, "Antigravity");
  await settings.getByRole("switch", { name: "Enable Antigravity", checked: true }).waitFor();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+u");
  const refresh = usage.getByRole("button", { name: "Refresh limits", exact: true });
  await segment("Usage metric", "Limits").click();
  await refresh.click();
  const left = usage.getByRole("region", { name: "Antigravity limits", exact: true });
  await left.locator(".us-left b").first().waitFor();
  assert.deepEqual(await left.locator(".us-left b").allInnerTexts(), ["75%", "100%", "40%"]);
  await left.getByRole("heading", { name: "Session · Claude and GPT" }).waitFor();
  await shot("01-limits");

  await segment("Usage metric", "Tokens").click();
  await totalIs(agentTotals.all);
  await shot("02-tokens");
  for (const [name, tokens] of [
    ["Antigravity", agentTotals.antigravity],
    ["OpenCode", agentTotals.opencode],
    ["Grok Build", agentTotals.grok],
    ["Pi", agentTotals.pi],
  ] as const) {
    await pick(name);
    await totalIs(tokens);
  }
  await pick("All providers");
  await totalIs(agentTotals.all);
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+u");
  await totalIs(agentTotals.all);
  await shot("03-light");
  await page.setViewportSize({ width: 620, height: 900 });
  await shot("04-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });

  await fakeProgram(tools, "agy", "antigravity", "signed-out");
  await segment("Usage metric", "Limits").click();
  await refresh.click();
  await usage.getByText("Antigravity: Sign in with Google under Settings").waitFor();
  await shot("05-signed-out");
  assert.deepEqual(errors, []);
  console.log("More agents passed.");
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
