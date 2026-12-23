import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "../packages/host";
import { runAgentWith, type RunInput } from "../packages/agents";
import { buildArgs } from "../packages/agents/fixtures/args";
import type { Model } from "../packages/agents/catalog";
import { fixture } from "./fixture";
import { tip } from "./ui";

// Run after build:web. The model lists are what the two CLIs report, in the shape the host
// passes on. A fake CLI takes the runs. No provider is contacted.
const levels = (...ids: string[]) => ids.map((id) => ({ id, description: "About " + id }));
const catalog: Record<string, Model[]> = {
  codex: [
    {
      id: "gpt-6.3-astra",
      name: "GPT-6.3-Astra",
      effort: "medium",
      efforts: levels("low", "medium", "high", "xhigh", "max", "ultra", "persistent"),
    },
    { id: "gpt-6.2-sol", name: "GPT-6.2-Sol", effort: "low", efforts: levels("low", "medium", "high") },
    { id: "gpt-6-luna", name: "GPT-6-Luna", effort: "medium", efforts: levels("low", "medium") },
  ],
  claude: [
    {
      id: "claude-opus-5-6",
      name: "Opus 5.6",
      efforts: levels("low", "medium", "high", "xhigh", "max"),
    },
    {
      id: "claude-fable-5-2",
      name: "Fable 5.2",
      efforts: levels("low", "medium", "high", "xhigh", "max"),
    },
    { id: "claude-haiku-5-5", name: "Haiku 5.5", efforts: [] },
    { id: "claude-opus-5-5", name: "Opus 5.5", efforts: levels("low", "high"), legacy: true },
  ],
};
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const fake = resolve("packages/agents/fixtures/fake-cli.ts");
const runs: { input: RunInput; args: string[] }[] = [];
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async (input, emit) => {
    runs.push({ input, args: buildArgs(input) });
    await runAgentWith(input, emit, [process.execPath, fake, input.provider, "ok"]);
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 }, colorScheme: "dark" });
  const errors: string[] = [];
  page.on("pageerror", (error) => errors.push(error.message));
  page.setDefaultTimeout(5000);
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    await route.fulfill({
      response,
      json: { ...(await response.json()), providers: { codex: true, claude: true } },
    });
  });
  await page.route("**/api/models", (route) =>
    route.fulfill({ json: catalog[route.request().postDataJSON()[0]] }),
  );
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const title = (name: string) => tip(page, name);
  const trigger = title("Select agent and model");
  const picker = page.getByRole("dialog", { name: "Choose model" });
  const rail = picker.getByRole("toolbar", { name: "Providers" });
  const rows = picker.getByRole("listbox", { name: "Models" }).getByRole("option");
  const search = picker.getByRole("combobox");
  const effort = picker.getByRole("radiogroup", { name: "Reasoning" }).getByRole("radio");
  const input = page.getByLabel("Message agent");
  const names = () => rows.evaluateAll((items) => items.map((item) => item.textContent));
  const selected = () => rows.and(picker.locator('[aria-selected="true"]')).allTextContents();
  const checked = () => effort.and(picker.locator('[aria-checked="true"]')).allTextContents();
  const focused = () => page.evaluate(() => document.activeElement?.textContent);
  const box = async (selector: string) => (await picker.locator(selector).boundingBox())!;
  const capture = async (name: string) => {
    if (!shots) return;
    await page.waitForTimeout(250);
    const area = (await chat.locator(".chat-compose").boundingBox())!;
    await page.screenshot({
      path: join(shots, name + ".png"),
      clip: { x: area.x + area.width - 700, y: area.y - 410, width: 740, height: area.height + 420 },
    });
  };

  // The trigger names the model and the level the CLI runs it at.
  await page.waitForFunction(
    () => document.querySelector("button.model")?.textContent === "GPT-6.3-AstraMedium",
  );
  await capture("trigger");

  // T3 Code's docked picker: rail, models, effort column, footer. Nothing is called a default.
  await trigger.click();
  await picker.waitFor();
  assert.equal((await picker.boundingBox())!.width, 554);
  assert.equal((await box(".chat-model-rail")).width, 44);
  assert.equal((await box(".chat-model-main")).height, 346);
  assert.equal((await box(".chat-model-effort")).width, 192);
  assert.equal((await rows.first().boundingBox())!.height, 32);
  assert.doesNotMatch((await picker.innerText()).toLowerCase(), /default|recommended/);
  const above = (await trigger.boundingBox())!;
  const popup = (await picker.boundingBox())!;
  assert.equal(popup.y + popup.height, above.y - 4, "The picker opens upward from its trigger");
  assert.ok(Math.abs(popup.x + popup.width - (above.x + above.width)) < 1, "aligned to its end");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "combobox");
  assert.equal(await rail.getByRole("button", { pressed: true }).getAttribute("aria-label"), "Codex");
  assert.deepEqual(await names(), ["GPT-6.3-Astra", "GPT-6.2-Sol", "GPT-6-Luna"]);
  assert.deepEqual(await selected(), ["GPT-6.3-Astra"]);
  assert.deepEqual(await effort.allTextContents(), [
    "Low",
    "Medium",
    "High",
    "Extra High",
    "Max",
    "Ultra",
    "Persistent",
  ]);
  assert.deepEqual(await checked(), ["Medium"]);
  await capture("codex");

  // A level is one click, and the picker stays open.
  await effort.nth(2).click();
  assert.deepEqual(await checked(), ["High"]);
  assert.equal(await trigger.textContent(), "GPT-6.3-AstraHigh");

  // Claude folds its older models behind a toggle at the end of the list.
  await rail.getByRole("button", { name: "Claude Code" }).click();
  assert.deepEqual(await names(), ["Opus 5.6", "Fable 5.2", "Haiku 5.5", "Show more"]);
  assert.deepEqual(await selected(), []);
  await rows.last().click();
  assert.deepEqual(await names(), ["Opus 5.6", "Fable 5.2", "Haiku 5.5", "Opus 5.5", "Show less"]);
  await capture("claude");

  // A picked model keeps the thread's level when it offers it, and focus moves to the levels.
  await rows.nth(1).click();
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "radio");
  assert.equal(await focused(), "High");
  assert.equal(await trigger.textContent(), "Fable 5.2High");
  assert.deepEqual(await selected(), ["Fable 5.2"]);
  assert.equal(await picker.locator(".chat-model-effort-head small").textContent(), "Fable 5.2");
  await picker.waitFor();

  // Keyboard: Down and Up move between levels, a letter finds one, Left returns to the search.
  await page.keyboard.press("ArrowDown");
  assert.equal(await focused(), "Extra High");
  await page.keyboard.press("m");
  assert.equal(await focused(), "Max");
  await page.keyboard.press("Enter");
  assert.equal(await trigger.textContent(), "Fable 5.2Max");
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement?.getAttribute("role")), "combobox");

  // A model without levels says so, and drops a level it cannot run at. The highlight is
  // still on the row the pointer picked, so Down moves to the one after it.
  await page.keyboard.press("ArrowDown");
  await page.keyboard.press("Enter");
  assert.equal(await trigger.textContent(), "Haiku 5.5");
  assert.equal(await picker.getByText("No effort levels", { exact: true }).count(), 1);
  assert.equal(await picker.locator(".chat-model-effort-head span").textContent(), "Effort");

  // Search spans both providers and hides the rail. Right picks the highlighted model.
  await search.fill("luna");
  assert.equal(await rail.count(), 0);
  assert.deepEqual(await names(), ["GPT-6-Luna"]);
  await capture("search");
  await search.press("ArrowRight");
  await page.waitForFunction(() => document.activeElement?.getAttribute("role") === "radio");
  assert.equal(await trigger.textContent(), "GPT-6-LunaMedium");
  await search.fill("gemini");
  assert.equal(await picker.getByText("No models found", { exact: true }).count(), 1);
  await search.fill("");

  // Favorites: a star keeps a model in the first tab, across reloads.
  await rail.getByRole("button", { name: "Favorites" }).click();
  assert.equal(await picker.getByText("No favorites yet", { exact: true }).count(), 1);
  await rail.getByRole("button", { name: "Claude Code" }).click();
  await rows.nth(1).hover();
  const saved = page.waitForResponse((response) => response.url().endsWith("/api/preferences"));
  await rows.nth(1).getByRole("button", { name: "Add to favorites" }).click();
  await saved;
  assert.equal(await rows.nth(0).textContent(), "Fable 5.2");
  await rail.getByRole("button", { name: "Favorites" }).click();
  assert.deepEqual(await names(), ["Fable 5.2"]);
  await capture("favorites");

  // Permissions sit one menu deeper in the footer. Escape closes the menu, then the picker.
  const permissions = picker.getByRole("button", { name: "Permissions: Full access" });
  const menu = picker.getByRole("menu", { name: "Permissions" });
  await permissions.click();
  await menu.waitFor();
  const footer = (await permissions.boundingBox())!;
  const opened = (await menu.boundingBox())!;
  assert.ok(opened.y + opened.height <= footer.y, "The menu opens upward from its trigger");
  await capture("permissions");
  await page.keyboard.press("Escape");
  await menu.waitFor({ state: "detached" });
  await picker.waitFor();
  await permissions.click();
  await menu.getByRole("menuitemradio", { name: "Supervised" }).click();
  await menu.waitFor({ state: "detached" });
  await picker.getByRole("button", { name: "Permissions: Supervised" }).waitFor();
  await page.keyboard.press("Escape");
  await picker.waitFor({ state: "detached" });

  // The run names the model and the level the composer shows.
  await input.fill("List the files");
  await page.keyboard.press("Enter");
  await chat.getByText(/model_reasoning_effort/).waitFor();
  assert.equal(runs[0].input.model, "gpt-6-luna");
  assert.equal(runs[0].input.effort, "medium");
  assert.match(runs[0].args.join(" "), /model_reasoning_effort="medium".*--model gpt-6-luna/);
  await title("Stop agent").waitFor({ state: "detached" });

  // A thread with no model of its own shows and runs the first one its CLI reports.
  await page.reload();
  await page.getByText("Add keyboard shortcuts", { exact: true }).click();
  await page.waitForFunction(
    () => document.querySelector("button.model")?.textContent === "GPT-6.3-AstraMedium",
  );
  await trigger.click();
  assert.equal(
    await rail.getByRole("button", { pressed: true }).getAttribute("aria-label"),
    "Favorites",
  );
  assert.deepEqual(await names(), ["Fable 5.2"]);
  await page.keyboard.press("Escape");
  await input.fill("Name the model");
  await page.keyboard.press("Enter");
  await chat.getByText(/model_reasoning_effort/).waitFor();
  assert.equal(runs[1].input.model, "gpt-6.3-astra");
  assert.equal(runs[1].input.effort, "medium");
  assert.deepEqual(errors, []);
  console.log("Model picker verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
