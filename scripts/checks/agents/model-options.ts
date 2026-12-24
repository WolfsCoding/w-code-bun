import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join, resolve } from "node:path";
import { chromium } from "playwright";
import { codexCache } from "../../../packages/agents/fixtures/fake-options";
import { fakeProgram } from "../../../packages/agents/fixtures/program";
import { startHost } from "../../../packages/host";
import { fixture } from "../../fixtures/fixture";
import { tip } from "../../fixtures/ui";

// Run after build:web. The real host starts fake CLIs from the PATH, which list their models as the
// real ones do and repeat what a turn sent them. The folders of the real CLIs are never read.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const tools = join(project.profile, "tools");
await fakeProgram(tools, "claude", "claude", "options");
await fakeProgram(tools, "codex", "codex", "ok");
process.env.PATH = tools + delimiter + process.env.PATH;
process.env.CLAUDE_CONFIG_DIR = join(project.profile, "claude-home");
process.env.CODEX_HOME = join(project.profile, "codex-home");
await Bun.write(join(process.env.CODEX_HOME, "models_cache.json"), JSON.stringify(codexCache));

const host = startHost({ ...project, assets: resolve("dist"), prices: async () => ({}) });
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 900 }, colorScheme: "dark" });
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(8000);
  await page.goto(host.url);
  const trigger = tip(page, "Select agent and model");
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const rail = (name: string) =>
    picker.getByRole("toolbar", { name: "Providers" }).getByRole("button", { name, exact: true });
  const option = (name: string) => picker.getByRole("option").filter({ hasText: name });
  const speeds = picker.getByRole("radiogroup", { name: "Speed" }).getByRole("radio");
  const speed = (name: string) => speeds.filter({ hasText: new RegExp("^" + name + "$") });
  const icon = (name: string) => trigger.getByRole("img", { name });
  const checked = () => speeds.and(picker.locator('[aria-checked="true"]')).allTextContents();
  const shot = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    await page.screenshot({ path: join(shots, name + ".png") });
  };
  const theme = (name: string) =>
    page
      .locator(".workbench")
      .evaluate((node, name) => void ((node as HTMLElement).dataset.theme = name), name);
  /** Sends a message and returns what the CLI says it was given. */
  async function send(text: string) {
    if (await picker.isVisible()) await page.keyboard.press("Escape");
    const input = page.getByLabel("Message agent");
    await input.fill(text);
    await input.press("Enter");
    const log = page.getByRole("log", { name: "Conversation" });
    // A switch of the provider puts the conversation so far before the message.
    const answer = log.getByText(new RegExp(`args=.*prompt=.*${text}$`, "s")).last();
    await answer.waitFor();
    return answer.innerText();
  }

  // Codex: the tiers of the model, with the normal one first. A model without tiers has no choice.
  await trigger.click();
  await speeds.first().waitFor();
  assert.deepEqual(await speeds.allTextContents(), ["Standard", "Fast", "Ultrafast"]);
  assert.deepEqual(await checked(), ["Standard"]);
  await speed("Ultrafast").click();
  assert.deepEqual(await checked(), ["Ultrafast"]);
  await icon("Ultrafast mode on").waitFor();
  await shot("01-codex-speed");
  assert.match(await send("one"), /"serviceTier":"ultrafast"/);
  await trigger.click();
  await option("GPT-6-Luna").click();
  await speeds.first().waitFor({ state: "detached" });
  await icon("Ultrafast mode on").waitFor({ state: "detached" });
  await option("GPT-6.3-Astra").click();
  assert.deepEqual(await checked(), ["Standard"], "The dearer speed does not come back by itself");
  assert.doesNotMatch(await send("two"), /serviceTier/);

  // Claude: Fast mode, only for the model that has it. The arrow keys move between the speeds.
  await trigger.click();
  await rail("Claude Code").click();
  await option("Opus 5.6").click();
  await speeds.first().waitFor({ state: "detached" });
  await option("Fable 5.2").click();
  assert.deepEqual(await speeds.allTextContents(), ["Standard", "Fast"]);
  // The picker moves the focus to the levels of a model it was given.
  await page.waitForFunction(() => document.activeElement?.closest(".chat-model-effort"));
  await speed("Standard").focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Enter");
  assert.deepEqual(await checked(), ["Fast"]);
  await icon("Fast mode on").waitFor();
  await shot("02-claude-speed");
  assert.match(await send("three"), /settings=\{"fastMode":true\}/);

  // Ultracode: on for the model that has it, and only while the thread has Full access.
  await trigger.click();
  const ultracode = picker.getByRole("button", { name: "Ultracode" });
  const permissions = picker.getByRole("button", { name: /^Permissions/ });
  const access = async (mode: string) => {
    await permissions.click();
    await picker.getByRole("menuitemradio", { name: mode }).click();
  };
  assert.equal(await ultracode.getAttribute("aria-pressed"), "false");
  await ultracode.click();
  await icon("Ultracode on").waitFor();
  await access("Supervised");
  assert.equal(await ultracode.getAttribute("aria-disabled"), "true");
  assert.equal(await ultracode.getAttribute("aria-pressed"), "false");
  await icon("Ultracode on").waitFor({ state: "detached" });
  await shot("05-ultracode-supervised");
  assert.match(await send("supervised"), /settings=\{"fastMode":true\}/);
  await trigger.click();
  await access("Full access");
  await icon("Ultracode on").waitFor();
  assert.match(await send("ultra"), /settings=\{"fastMode":true,"ultracode":true\}/);
  await trigger.click();
  await option("Opus 4.6").click();
  await ultracode.waitFor({ state: "detached" });
  await option("Fable 5.2").click();
  assert.equal(await ultracode.getAttribute("aria-pressed"), "false");
  await ultracode.click();
  await speed("Fast").click();
  await theme("light");
  await shot("03-light");
  await page.setViewportSize({ width: 700, height: 800 });
  await shot("04-narrow");
  await page.setViewportSize({ width: 1550, height: 900 });
  await theme("midnight");
  await speed("Standard").click();
  await ultracode.click();
  assert.doesNotMatch(await send("four"), /settings=/);

  assert.deepEqual(errors, []);
  console.log("Model options OK");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
