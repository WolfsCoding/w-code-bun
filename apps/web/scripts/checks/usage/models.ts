// Run after build:web. On the Usage page one model is mapped to another and counts at its price,
// and models are left out of every total. Both stay after a reload. The usage is made up.
// Screenshots go to the folder given, or artifacts/usage-models.
import { chromium } from "playwright";
import { mkdir, realpath, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { agentLogsAt, agentTotals } from "@w-code/agents/fixtures/agent-logs";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/usage-models");
await mkdir(shots, { recursive: true });
const project = await fixture();
const logs = await agentLogsAt(
  await realpath(project.profile),
  await realpath(project.root),
  Date.now(),
);
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  logs,
  prices: async () => ({}),
  run: async () => {},
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const segment = (group: string, name: string) =>
    usage.getByRole("group", { name: group }).getByRole("button", { name, exact: true });
  const totalIs = (tokens: number) =>
    usage.locator('.us-total[data-tip="' + tokens.toLocaleString("en-US") + ' tokens"]').waitFor();
  const model = (name: string) =>
    usage.locator(".us-models tbody tr").filter({ has: page.getByText(name, { exact: true }) });
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }

  await page.locator(".threadbar").waitFor();
  await page.keyboard.press("Control+u");
  await segment("Usage metric", "Tokens").click();
  await totalIs(agentTotals.all);
  await usage.getByRole("button", { name: "Model prices…", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Custom model prices", exact: true });
  const row = (name: string) => editor.getByRole("group", { name: "Prices of " + name, exact: true });
  const cell = (name: string, label: string) => row(name).getByLabel(label, { exact: true });
  const add = editor.getByRole("button", { name: "Add model price", exact: true });
  const save = editor.getByRole("button", { name: "Save prices", exact: true });
  async function type(name: string, label: string, text: string) {
    await cell(name, label).fill(text);
    // The list of suggestions covers the next row.
    if (label === "Model ID" || label === "Map to")
      await page.getByRole("option", { name: text, exact: true }).click();
  }
  await type("new model", "Model ID", "made-up-coder");
  await type("made-up-coder", "Input price", "1000000");
  await type("made-up-coder", "Output price", "1000000");
  await add.click();
  await type("new model", "Model ID", "pi-model");
  await type("pi-model", "Map to", "made-up-coder");
  await row("pi-model").getByText("Counted as made-up-coder", { exact: true }).waitFor();
  assert.equal(await cell("pi-model", "Input price").count(), 0);
  await shot("01-map-to");

  // Two models cannot count as each other.
  await type("made-up-coder", "Map to", "pi-model");
  await save.click();
  await editor.getByText("These mappings lead back to the same model.").waitFor();
  await cell("made-up-coder", "Map to").fill("");
  assert.equal(await cell("made-up-coder", "Input price").inputValue(), "1000000");
  await page.setViewportSize({ width: 560, height: 900 });
  await cell("made-up-coder", "Input price").focus();
  await shot("02-map-to-narrow");
  await page.setViewportSize({ width: 1450, height: 900 });
  await save.click();
  await editor.waitFor({ state: "detached" });

  // At a dollar a token the cost is the number of tokens: 1,020 of its own and 950 of Pi's model.
  await model("pi-model").waitFor({ state: "detached" });
  assert.deepEqual(await model("made-up-coder").locator(".us-cost").allInnerTexts(), [
    "$1,020.00",
    "$950.00",
  ]);
  await totalIs(agentTotals.all);
  await shot("03-mapped");

  // A model that is left out counts nowhere.
  const filter = usage.getByRole("button", { name: "Models", exact: true });
  await filter.click();
  const list = page.getByRole("dialog", { name: "Models that count", exact: true });
  await list.getByLabel("grok-made-up", { exact: true }).uncheck();
  await totalIs(agentTotals.all - 2100);
  await model("grok-made-up").waitFor({ state: "detached" });
  await shot("04-filter");
  await list.getByLabel("All models", { exact: true }).check();
  await totalIs(agentTotals.all);
  await list.getByLabel("All models", { exact: true }).uncheck();
  await totalIs(0);
  // The models are listed by the IDs they were used with, so a mapped one can be picked alone.
  await list.getByLabel("pi-model", { exact: true }).check();
  await totalIs(950);
  await page.keyboard.press("Escape");
  await list.waitFor({ state: "detached" });
  await usage.waitFor();

  await page.reload();
  await page.locator(".threadbar").waitFor();
  await page.keyboard.press("Control+u");
  await totalIs(950);
  await model("made-up-coder").locator(".us-cost").getByText("$950.00", { exact: true }).waitFor();
  await page.setViewportSize({ width: 560, height: 900 });
  await filter.click();
  await shot("05-filter-narrow");
  await page.keyboard.press("Escape");
  await page.setViewportSize({ width: 400, height: 900 });
  await shot("06-narrower");
  await page.setViewportSize({ width: 1020, height: 900 });
  await shot("07-medium");
  assert.deepEqual(errors, []);
  console.log("Usage models passed.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
