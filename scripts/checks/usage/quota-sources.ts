// Run after build:web. A made-up CLIProxyAPI hub and HTTP source are added in Settings, show on
// the Usage page and are removed again. Screenshots go to the folder given, or artifacts/quota-sources.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "../../fixtures/fixture";
import { startHost } from "../../../packages/host";
import { memorySecrets, type SecretStore } from "../../../packages/connect/secrets";
import { quotaSources } from "../../../packages/agents/fixtures/quota-sources";

const shots = resolve(process.argv[2] ?? "artifacts/quota-sources");
await mkdir(shots, { recursive: true });
const project = await fixture();
const fake = quotaSources();
const kept = new Map<string, SecretStore>();
const host = startHost({
  database: project.database,
  assets: resolve("dist"),
  run: async () => {},
  mcpSecrets: (key) => kept.get(key) ?? kept.set(key, memorySecrets()).get(key)!,
});
const browser = await chromium.launch();
const errors: string[] = [];
const answers: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 1000 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  page.on("response", async (response) => {
    if (/Limits?(Source)?s?$/.test(response.url())) answers.push(await response.text().catch(() => ""));
  });
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const settings = page.getByRole("dialog", { name: "Settings" });
  const usage = page.getByRole("dialog", { name: "Usage", exact: true });
  const shot = async (name: string) => {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  };
  await page.locator(".threadbar").waitFor();
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Providers", exact: true }).click();

  // A hub needs its key, and a wrong one is named without repeating it.
  await settings.getByRole("button", { name: "Add hub…", exact: true }).click();
  const hub = page.getByRole("dialog", { name: "Add a CLIProxyAPI hub", exact: true });
  await hub.getByLabel("Hub URL", { exact: true }).fill(fake.hub);
  await hub.getByRole("button", { name: "Add hub", exact: true }).click();
  await hub.getByText("A hub needs its management key.").waitFor();
  await hub.getByLabel("Management key", { exact: true }).fill(fake.key);
  await hub.getByLabel("Label (optional)", { exact: true }).fill("Team hub");
  await shot("01-add-hub");
  await hub.getByRole("button", { name: "Add hub", exact: true }).click();
  await settings.getByText("CLIProxyAPI hub · 3 accounts, 1 could not be read").waitFor();
  await settings.getByRole("button", { name: "Add HTTP source…", exact: true }).click();
  const http = page.getByRole("dialog", { name: "Add an HTTP quota source", exact: true });
  await http.getByLabel("Endpoint URL", { exact: true }).fill(fake.origin + "/quota");
  await http.getByLabel("Bearer token (optional)", { exact: true }).fill(fake.token);
  await http.getByRole("button", { name: "Add source", exact: true }).click();
  await settings.getByText("HTTP source · 1 account", { exact: true }).waitFor();
  await shot("02-sources");
  await settings.getByRole("button", { name: "Close", exact: true }).click();

  await page.keyboard.press("Control+u");
  const left = (name: string) =>
    usage.getByRole("region", { name: name + " limits", exact: true }).locator(".us-left b");
  await left("person1@example.com").first().waitFor();
  assert.deepEqual(await left("person1@example.com").allInnerTexts(), ["80%", "45%"]);
  assert.deepEqual(await left("person2@example.com").allInnerTexts(), ["90%", "10%", "95%"]);
  assert.deepEqual(await left("My coding plan").allInnerTexts(), ["65%"]);
  await usage.getByText("person3@example.com: The provider refused the hub (HTTP 403).").waitFor();
  await usage.getByText("Team hub also has accounts that can't be read here: xai.").waitFor();
  await shot("03-limits");
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot("04-limits-end");
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await left("My coding plan").waitFor({ state: "detached" });
  assert.equal(await left("person1@example.com").count(), 0);
  assert.equal(await left("person2@example.com").count(), 3);
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });

  // Removing one asks first and deletes its key.
  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Providers", exact: true }).click();
  await settings.getByRole("button", { name: "Remove Team hub", exact: true }).click();
  const confirmation = page.getByRole("alertdialog", { name: "Remove Team hub?" });
  await confirmation.getByRole("button", { name: "Remove source", exact: true }).click();
  await settings.getByText("Team hub", { exact: true }).waitFor({ state: "detached" });
  const values = await Promise.all([...kept.values()].map((secret) => secret.get()));
  assert.deepEqual(values, [null, fake.token]);
  // No answer to the page held a key.
  assert(answers.length > 3);
  for (const secret of [fake.key, fake.token])
    assert(!answers.some((answer) => answer.includes(secret)));
  assert.deepEqual(errors, []);
  console.log("Quota sources passed.");
} finally {
  await browser.close();
  await host.close();
  await fake.stop();
  await rm(project.profile, { recursive: true, force: true }).catch(() => {});
}
