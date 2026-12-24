import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "../../../packages/agents/fixtures/program";
import { fakeSource, withoutClis } from "../../../packages/agents/fixtures/source";
import { startHost } from "../../../packages/host";
import { fixture } from "../../fixtures/fixture";
import { tip } from "../../fixtures/ui";

// Run after build:web. What ACP agents can do inside a turn, with fake agents on the PATH: they ask
// questions with a form and show the agents they start. The home folder is an empty one.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const home = join(project.profile, "home");
await mkdir(home);
const browser = await chromium.launch();
withoutClis(home);
const tools = join(project.profile, "tools");
await fakeProgram(tools, "codex", "codex", "account");
await fakeProgram(tools, "kiro-cli", "kiro", "account");
process.env.PATH = tools + delimiter + process.env.PATH;
const source = fakeSource();
const host = startHost({
  ...project,
  assets: resolve("dist"),
  prices: async () => ({}),
  cliSource: source.redirect,
});
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: "dark" });
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(8000);
async function shot(name: string) {
  if (!shots) return;
  for (const theme of ["light", "midnight"]) {
    await page.evaluate(
      (theme) => document.querySelector(".workbench")!.setAttribute("data-theme", theme),
      theme,
    );
    await page.screenshot({ path: join(shots, `${name}-${theme}.png`) });
  }
}
try {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  await tip(page, "Settings").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
  await settings.getByRole("switch", { name: "Use Kiro" }).click();
  await settings.getByText("Signed in as sam@example.com").waitFor();
  await page.keyboard.press("Escape");
  await tip(page, "New Thread").first().click();
  await tip(page, "Select agent and model").click();
  const picker = page.getByRole("dialog", { name: "Choose model" });
  await picker
    .getByRole("toolbar", { name: "Providers" })
    .getByRole("button", { name: "Kiro", exact: true })
    .click();
  await picker.getByRole("option").filter({ hasText: "Default model" }).click();
  await page.keyboard.press("Escape");
  const log = page.getByRole("log", { name: "Conversation" });
  async function send(text: string) {
    await page.getByLabel("Message agent").fill(text);
    await page.getByLabel("Message agent").press("Enter");
  }

  // A form of the agent is a card with questions. One that can be left out does not hold it back.
  await send("Please ask me first");
  const card = page.getByRole("group", { name: "Agent questions" });
  await card.getByText("Where should the index live?").waitFor();
  const submit = card.getByRole("button", { name: "Submit answers" });
  assert.equal(await submit.isDisabled(), true);
  await card.getByLabel("SQLite").check();
  await card.getByRole("textbox", { name: "Which port?" }).fill("8080");
  await shot("01-questions");
  await submit.click();
  await log.getByText('"content":{"store":"1","port":8080}').waitFor();

  // An agent it starts is one row, with its work and its answer inside.
  await send("Now use a subagent");
  await log.getByText("Both are back.").waitFor();
  const strip = page.getByRole("region", { name: "Subagents" });
  await strip.getByRole("button", { name: "Subagents" }).click();
  await strip.getByText("Read the search code").click();
  await strip.getByText("The index is read twice.").first().waitFor();
  await shot("02-subagent");
  await page.setViewportSize({ width: 420, height: 800 });
  await page.keyboard.press("Control+b");
  await shot("03-narrow");
  assert.deepEqual(errors, []);
  console.log("ACP sessions passed: a form of questions and a subagent with its work.");
} catch (error) {
  if (shots) await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
