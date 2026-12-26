import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { codexCache } from "@w-code/agents/fixtures/fake-options";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { startHost } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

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

const host = startHost({ ...project, assets: repoPath("dist"), prices: async () => ({}) });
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
  /** Chooses a model and waits for the picker to move the focus to its levels, a frame later. */
  const pick = async (name: string) => {
    await option(name).click();
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(() => setTimeout(done))));
  };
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
  await pick("GPT-6-Luna");
  await speeds.first().waitFor({ state: "detached" });
  await icon("Ultrafast mode on").waitFor({ state: "detached" });
  await pick("GPT-6.3-Astra");
  assert.deepEqual(await checked(), ["Standard"], "The dearer speed does not come back by itself");
  assert.doesNotMatch(await send("two"), /serviceTier/);

  // Claude: Fast mode, only for the model that has it. The arrow keys move between the speeds.
  await trigger.click();
  await rail("Claude Code").click();
  await pick("Opus 5.6");
  await speeds.first().waitFor({ state: "detached" });
  await pick("Fable 5.2");
  assert.deepEqual(await speeds.allTextContents(), ["Standard", "Fast"]);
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
  await pick("Opus 4.6");
  await ultracode.waitFor({ state: "detached" });
  // The size of the context window is a model of its own to the CLI. The arrow keys reach it.
  const windows = picker.getByRole("radiogroup", { name: "Context window" }).getByRole("radio");
  assert.deepEqual(await windows.allTextContents(), ["200K", "1M"]);
  for (const key of ["ArrowDown", "ArrowDown", "ArrowDown", "Enter"]) await page.keyboard.press(key);
  assert.equal(await windows.nth(1).getAttribute("aria-checked"), "true");
  assert.match((await trigger.textContent())!, /^Opus 4\.6.*1M$/);
  await pick("Opus 4.6");
  assert.equal(await windows.nth(1).getAttribute("aria-checked"), "true", "It keeps its window");
  await shot("06-window");
  assert.match(await send("long"), /--model claude-opus-4-6\[1m\]/);
  await trigger.click();
  await pick("Fable 5.2");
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

  // Settings → Providers: hide a listed model, and add one that the CLI does not list.
  const settings = page.getByRole("dialog", { name: "Settings" });
  const models = settings.locator(".provider-editor");
  const add = models.locator(".model-new").getByRole("button", { name: "Add" });
  const id = models.getByLabel("Model ID");
  const button = (name: string) => models.getByRole("button", { name, exact: true });
  async function openModels() {
    await tip(page, "Settings").click();
    await settings.getByRole("button", { name: "Providers", exact: true }).click();
    await settings.getByRole("navigation", { name: "Providers" }).getByText("Claude Code").click();
  }
  async function closeModels() {
    await page.keyboard.press("Escape");
    await settings.waitFor({ state: "detached" });
  }
  await openModels();
  await models.getByRole("switch", { name: "Show Opus 4.6 in the model picker" }).click();
  await button("Add custom model").click();
  await id.fill("claude-fable-5-2");
  await add.click();
  await models.getByText("That model is already built in.").waitFor();
  await id.fill("claude next");
  await add.click();
  await models.getByText("Use only letters").waitFor();
  await id.fill("claude-next-6");
  await shot("07-add-model");
  await page.setViewportSize({ width: 520, height: 800 });
  await shot("08-add-model-narrow");
  await page.setViewportSize({ width: 1550, height: 900 });
  await add.click();
  const more = (name: string, item: string) =>
    button("More actions for " + name)
      .click()
      .then(() => page.getByRole("menuitem", { name: item }).click());
  await more("claude-next-6", "Edit name and options");
  const editor = models.getByRole("group", { name: "Edit claude-next-6" });
  await editor.getByLabel("Display name").fill("Next 6");
  await choose(
    models.getByRole("combobox", { name: "Copy options from a built-in model" }),
    "claude-fable-5-2",
  );
  await editor.getByLabel("Display name").focus();
  await page.keyboard.press("Enter");
  await models.getByText("Next 6", { exact: true }).waitFor();
  await theme("light");
  await shot("09-models-light");
  await theme("midnight");
  await shot("10-models");
  await closeModels();

  await trigger.click();
  await option("Next 6").waitFor();
  await option("Opus 4.6").waitFor({ state: "detached" });
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      response
        .request()
        .postDataJSON()[0]
        .threads.some((t: { model: string }) => t.model === "claude-next-6"),
  );
  await pick("Next 6");
  assert.deepEqual(await speeds.allTextContents(), ["Standard", "Fast"], "It is like Fable 5.2");
  await speed("Fast").click();
  await ultracode.waitFor();
  await tip(picker, "Add to favorites").last().click();
  await shot("11-custom-model");
  assert.match(await send("next"), /--model claude-next-6 .*\|settings=\{"fastMode":true\}/);

  // The host keeps both, and a removed model leaves the picker with its star.
  await saved;
  await page.reload();
  await trigger.click();
  await option("Next 6").waitFor();
  assert.equal(await option("Opus 4.6").count(), 0);
  await page.keyboard.press("Escape");
  await openModels();
  assert.equal(await button("Remove Next 6 from favorites").getAttribute("aria-pressed"), "true");
  await more("Next 6", "Remove");
  await page
    .getByRole("alertdialog", { name: "Remove Next 6?" })
    .getByRole("button", { name: "Remove" })
    .click();
  await models.getByRole("switch", { name: "Show Opus 4.6 in the model picker" }).click();
  await closeModels();
  await trigger.click();
  await rail("Claude Code").click();
  await option("Opus 4.6").waitFor();
  assert.equal(await option("Next 6").count(), 0);
  assert.match((await trigger.textContent())!, /^claude-next-6/, "The thread keeps its model");

  assert.deepEqual(errors, []);
  console.log("Model options OK");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
