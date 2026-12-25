import { strict as assert } from "node:assert";
import { mkdir, rm } from "node:fs/promises";
import { delimiter, join } from "node:path";
import { chromium } from "playwright";
import { fakeProgram } from "@w-code/agents/fixtures/program";
import { fakeSource, withoutClis } from "@w-code/agents/fixtures/source";
import { startHost, type HostOptions } from "@w-code/server";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. What ACP agents can do inside a turn, with fake agents on the PATH: they ask
// questions with a form, show the agents they start have options of their own, use W
// Code's tools without HTTP and stay when they cannot open a session again. The home folder is an empty one.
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
const forgetful = await fakeProgram(join(project.profile, "my tools"), "forgetful", "acp", "forgetful");
const added = await fakeProgram(join(project.profile, "my tools"), "opencode", "acp", "options");
process.env.PATH = tools + delimiter + process.env.PATH;
const source = fakeSource();
const options: HostOptions = {
  ...project,
  assets: repoPath("dist"),
  prices: async () => ({}),
  cliSource: source.redirect,
};
let host = startHost(options);
const errors: string[] = [];
const page = await browser.newPage({ viewport: { width: 1400, height: 900 }, colorScheme: "dark" });
page.on("pageerror", (error) => errors.push(error.message));
page.setDefaultTimeout(8000);
function alive(pid: number) {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}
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
  for (const [name, program] of [
    ["My agent", added],
    ["Forgetful", forgetful],
  ]) {
    await settings.getByRole("button", { name: "Add account…" }).click();
    await choose(page.getByRole("dialog").getByRole("combobox", { name: "Provider" }), "acp");
    const add = page.getByRole("dialog", { name: "Add agent", exact: true });
    await add.getByLabel("Name", { exact: true }).fill(name);
    await add.getByLabel("Program").fill(program);
    await add.getByLabel("Launch arguments, one per line").fill("acp");
    await add.getByRole("button", { name: "Add agent" }).click();
    await add.waitFor({ state: "detached" });
  }
  await page.keyboard.press("Escape");
  const picker = page.getByRole("dialog", { name: "Choose model" });
  async function pick(provider: string, model: string) {
    await tip(page, "Select agent and model").click();
    const rail = picker.getByRole("toolbar", { name: "Providers" });
    await rail.getByRole("button", { name: provider, exact: true }).click();
    await picker.getByRole("option").filter({ hasText: model }).click();
  }
  await tip(page, "New Thread").first().click();
  await pick("Kiro", "Default model");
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
  const next = card.getByRole("button", { name: "Next", exact: true });
  await card.getByRole("radio", { name: "SQLite" }).click();
  const port = card.getByRole("textbox", { name: "Which port?" });
  await port.waitFor();
  assert.equal(await next.isDisabled(), true);
  await port.fill("8080");
  await shot("01-questions");
  await next.click();
  await card.getByRole("button", { name: "Submit answers" }).click();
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
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 1400, height: 900 });

  // An agent's own options are below its reasoning levels, and the thread keeps them.
  await tip(page, "New Thread").first().click();
  await pick("My agent", "Large");
  const own = picker.getByRole("group", { name: "Agent options" });
  await choose(own.getByRole("combobox", { name: "Style" }), "plan");
  await own.getByLabel("Search the web").check();
  await shot("04-options");
  await page.keyboard.press("Escape");
  const saved = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!response.request().postData()?.includes("style plan, web true"),
  );
  await send("How are you set?");
  await log.getByText("new with model large, effort low, style plan, web true.").waitFor();
  await saved;
  await host.close();
  host = startHost(options);
  await page.goto(host.url);
  await send("And after a restart?");
  await log.getByText("load with model large, effort low, style plan, web true.").waitFor();

  // An agent that can only start servers itself gets W Code's tools, and one that cannot open a
  // session again waits for the next message.
  await tip(page, "New Thread").first().click();
  await pick("Forgetful", "Large");
  await page.keyboard.press("Escape");
  await send("Please list projects");
  await log.getByText('"name": "orbit"').waitFor();
  await send("And list projects again");
  await log.getByText('"name": "orbit"').nth(1).waitFor();
  await send("So how many?");
  const pid = Number(
    /Turn 3 of process (\d+)/.exec((await log.getByText("Turn 3 of process").textContent())!)?.[1],
  );
  process.kill(pid, 0);
  const row = page.locator(".threadbar [data-thread]").filter({ hasText: "Please list projects" });
  await row.hover();
  await row.getByRole("button", { name: "Settle" }).click();
  for (let i = 0; i < 300 && alive(pid); i++)
    await page.evaluate(() => new Promise((done) => requestAnimationFrame(done)));
  assert.ok(!alive(pid), "Settling the thread ends its agent");
  assert.deepEqual(errors, []);
  console.log(
    "ACP sessions passed: a form of questions, a subagent with its work, an agent's own options, W Code's tools over a program and an agent that stays between turns.",
  );
} catch (error) {
  if (shots) await page.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  source.stop();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
