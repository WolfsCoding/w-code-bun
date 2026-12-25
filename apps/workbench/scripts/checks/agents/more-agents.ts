import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import { chromium } from "playwright";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { startHost } from "@w-code/host";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. Installs OpenCode and Grok Build with their real commands from a local server,
// and talks to fake ones: modes, models, questions and subagents. The home folder is an empty one.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
await mkdir(home);
const browser = await chromium.launch();
withoutClis(home);
const source = fakeSource();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  prices: async () => ({}),
  cliSource: source.redirect,
});
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme: "dark" });
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(10000);
const shot = async (name: string) => {
  if (!shots) return;
  await page.evaluate(() => document.fonts.ready);
  await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
};
const theme = (name: string) =>
  page.evaluate((name) => document.querySelector(".workbench")!.setAttribute("data-theme", name), name);
const settings = page.getByRole("dialog", { name: "Settings" });
const row = (name: string) => settings.locator(".pref-provider").filter({ hasText: name });
const log = page.getByRole("log", { name: "Conversation" });
const menu = page.getByRole("menu", { name: "Permissions" });
async function providers() {
  await tip(page, "Settings").click();
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
}
async function install(name: string) {
  await settings.getByRole("switch", { name: `Use ${name}` }).click();
  await row(name).getByText("CLI not found").waitFor();
  await row(name)
    .getByRole("button", { name: `Install… ${name}`, exact: true })
    .click();
  const dialog = page.getByRole("dialog", { name: `${name} CLI` });
  await dialog.getByRole("button", { name: `Install ${name}`, exact: true }).click();
  await dialog.getByText("Done.").waitFor();
  await shot("installed-" + name);
  await dialog.getByRole("button", { name: "Close", exact: true }).click();
  await row(name).getByText("1.0.0").waitFor();
}
async function pick(provider: string, model: string, effort?: string) {
  await tip(page, "New Thread").first().click();
  await tip(page, "Select agent and model").click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const rail = picker.getByRole("toolbar", { name: "Providers" });
  await rail.getByRole("button", { name: provider, exact: true }).click();
  await picker.getByRole("option").filter({ hasText: model }).click();
  if (effort) await picker.getByText(effort, { exact: true }).click();
  await shot("picker-" + provider);
  await page.keyboard.press("Escape");
}
async function mode(name: string, all: string[]) {
  await page.keyboard.press("Control+Shift+A");
  const items = await menu.getByRole("menuitemradio").all();
  assert.deepEqual(await Promise.all(items.map((item) => item.getAttribute("aria-label"))), all);
  await menu.getByRole("menuitemradio", { name }).click();
}
async function send(text: string) {
  await page.getByLabel("Message agent").fill(text);
  await page.getByLabel("Message agent").press("Enter");
}
try {
  await page.goto(host.url);
  await providers();
  await install("OpenCode");
  await install("Grok Build");
  await row("Grok Build").getByText("Not signed in").waitFor();
  await row("Grok Build").getByRole("button", { name: "Sign in… Grok Build" }).click();
  const cli = page.getByRole("dialog", { name: "Grok Build CLI" });
  await cli.getByRole("button", { name: "Sign in with xAI" }).click();
  await cli.getByRole("textbox", { name: "Reply to the command" }).fill("good code");
  await page.keyboard.press("Enter");
  await cli.getByText("Done.").waitFor();
  await cli.getByRole("button", { name: "Close", exact: true }).click();
  await row("Grok Build").getByText("Signed in").waitFor();
  await shot("providers");
  await page.keyboard.press("Escape");

  // Supervised is an agent of W Code's own, and Full access the one OpenCode starts with.
  await pick("OpenCode", "Anthropic/claude");
  await mode("Supervised", ["Supervised", "Full access"]);
  await send("How are you held?");
  await log.getByText("new with model anthropic/claude, mode w-code-supervised.").waitFor();
  await send("Please change it");
  const approval = page.getByRole("group", { name: "Approval required" });
  await approval.getByRole("button", { name: "Approve" }).click();
  await log.getByText("Answered id-allow_once.").waitFor();
  await mode("Full access", ["Supervised", "Full access"]);
  await send("Use a subagent");
  await log.getByText("Both are back.").waitFor();
  const strip = page.getByRole("region", { name: "Subagents" });
  await strip.getByRole("button", { name: "Subagents" }).click();
  await strip.getByText("Read the search code").click();
  await shot("subagent-OpenCode");
  await send("And now?");
  await log.getByText("resume with model anthropic/claude, mode build.").waitFor();
  await shot("opencode");

  // Grok has its mode from the command line, and levels of its own for each model.
  await pick("Grok Build", "Grok Build", "High");
  await mode("Auto", ["Supervised", "Auto", "Full access"]);
  await send("How are you held?");
  await log.getByText("new with mode auto, model grok-build, effort high.").waitFor();
  await send("Please ask me");
  const card = page.getByRole("group", { name: "Agent questions" });
  await card.getByText("Which store?").waitFor();
  await shot("question-Grok");
  await card.getByLabel("Memory").check();
  await card.getByLabel("Lint").check();
  await card.getByRole("button", { name: "Submit answers" }).click();
  await log.getByText('"Which checks?":["Lint"]').waitFor();
  await send("Use a subagent");
  await log.getByText("Both are back.").waitFor();
  await shot("grok");

  await theme("light");
  await page.setViewportSize({ width: 620, height: 900 });
  await page.keyboard.press("Control+b");
  await shot("narrow-light");
  assert.deepEqual(errors, []);
  console.log(
    "OpenCode and Grok Build work: install, sign-in, modes, models, approval, questions, subagents and session.",
  );
} catch (error) {
  await shot("failure");
  throw error;
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
