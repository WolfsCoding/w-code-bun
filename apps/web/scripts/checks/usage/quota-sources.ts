// Run after build:web. A made-up CLIProxyAPI hub and HTTP source are added in Settings, edited, pooled
// with the CLIs' accounts on the Usage page and removed again. Screenshots go to the folder given, or
// artifacts/quota-sources.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { memorySecrets, type SecretStore } from "@w-code/connect/secrets";
import { quotaSources } from "@w-code/agents/fixtures/quota-sources";
import { personOf } from "@w-code/agents/limits";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/quota-sources");
await mkdir(shots, { recursive: true });
const project = await fixture();
const now = Date.now();
const hour = 3600000;
const fake = quotaSources({ now });
const kept = new Map<string, SecretStore>();
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: async () => {},
  // Codex has an account of its own here, and Claude Code one that the hub has as well.
  limits: async () => [
    {
      provider: "codex",
      checkedAt: now,
      person: personOf("codex", "sam@example.com"),
      resets: { count: 1 },
      windows: [
        { label: "Session", usedPercent: 60, minutes: 300, resetsAt: now + hour },
        { label: "Weekly", usedPercent: 25, minutes: 10080, resetsAt: now + 30 * hour },
      ],
    },
    {
      provider: "claude",
      checkedAt: now,
      person: personOf("claude", "person2@example.com"),
      windows: [
        { label: "Session", usedPercent: 10, minutes: 300, resetsAt: now + hour },
        { label: "Weekly", usedPercent: 90, minutes: 10080, resetsAt: now + 48 * hour },
        { label: "Fable", usedPercent: 5, minutes: 10080 },
      ],
    },
  ],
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
  await settings.getByRole("button", { name: "Add source", exact: true }).click();
  await page.getByRole("menuitem", {name: "CLIProxyAPI hub"}).click();
  const hub = page.getByRole("dialog", { name: "Add a CLIProxyAPI hub", exact: true });
  await hub.getByLabel("Hub URL", { exact: true }).fill(fake.hub);
  await hub.getByRole("button", { name: "Add hub", exact: true }).click();
  await hub.getByText("A hub needs its management key.").waitFor();
  await hub.getByLabel("Management key", { exact: true }).fill(fake.key);
  await hub.getByLabel("Label (optional)", { exact: true }).fill("Team hub");
  await shot("01-add-hub");
  await hub.getByRole("button", { name: "Add hub", exact: true }).click();
  await settings.getByText("CLIProxyAPI hub · 3 accounts, 1 could not be read").waitFor();
  await settings.getByRole("button", { name: "Add source", exact: true }).click();
  await page.getByRole("menuitem", {name: "HTTP source"}).click();
  const http = page.getByRole("dialog", { name: "Add an HTTP quota source", exact: true });
  await http.getByLabel("Endpoint URL", { exact: true }).fill(fake.origin + "/page");
  await http.getByLabel("Bearer token (optional)", { exact: true }).fill(fake.token);
  await http.getByLabel("Label (optional)", { exact: true }).fill("Quotas");
  await http.getByRole("button", { name: "Add source", exact: true }).click();
  await settings.getByText("HTTP source · The source did not answer with JSON.").waitFor();

  // Editing keeps the token, which is not shown, unless the address moves to another server.
  await settings.getByRole("button", { name: "Edit Quotas", exact: true }).click();
  const editor = page.getByRole("dialog", { name: "Edit HTTP quota source", exact: true });
  const token = editor.getByLabel("Bearer token (optional)", { exact: true });
  assert.equal(await token.inputValue(), "");
  await editor.getByLabel("Endpoint URL", { exact: true }).fill("http://127.0.0.1:1/quota");
  await editor.getByRole("button", { name: "Save source", exact: true }).click();
  await editor.getByText("The address is on another server.").waitFor();
  await shot("05-edit");
  await editor.getByLabel("Endpoint URL", { exact: true }).fill(fake.origin + "/quota");
  await editor.getByLabel("Label (optional)", { exact: true }).fill("My quotas");
  await editor.getByRole("button", { name: "Save source", exact: true }).click();
  await settings.getByText("My quotas", { exact: true }).waitFor();
  await settings.getByText("HTTP source · 1 account", { exact: true }).waitFor();
  await shot("02-sources");
  await settings.getByRole("button", { name: "Close", exact: true }).click();

  await page.keyboard.press("Control+u");
  const left = (name: string) =>
    usage.getByRole("region", { name: name + " limits", exact: true }).locator(".us-left b");
  await left("My coding plan").waitFor();
  // 40% and 80% of the sessions are left, and 75% and 45% of the weeks.
  assert.deepEqual(await left("Codex").allInnerTexts(), ["60%", "60%"]);
  const pool = usage.getByRole("region", { name: "Codex limits", exact: true });
  await pool.getByText("2 accounts", { exact: true }).waitFor();
  assert.match(await pool.locator(".us-next").first().innerText(), /^↻ \+30% in (1h 0m|59m)$/);
  await pool.getByRole("button", { name: /^person1@example\.com, Session: 80% left, / }).click();
  const details = page.getByRole("dialog", { name: "person1@example.com Session", exact: true });
  await details.getByText("Team hub", { exact: true }).waitFor();
  await shot("06-pool-details");
  await page.keyboard.press("Escape");
  // Claude's account is on this computer and in the hub, and counts once.
  assert.deepEqual(await left("Claude Code").allInnerTexts(), ["90%", "10%", "95%"]);
  await usage.getByRole("button", { name: /^Session: 90% left/ }).click();
  const claude = page.getByRole("dialog", { name: "Claude Code Session", exact: true });
  await claude.getByText("Also in", { exact: true }).waitFor();
  await page.keyboard.press("Escape");
  assert.deepEqual(await left("My coding plan").allInnerTexts(), ["65%"]);
  await usage.getByText("person3@example.com: The provider refused the hub (HTTP 403).").waitFor();
  await usage.getByText("Team hub also has accounts that can't be read here: xai.").waitFor();
  await shot("03-limits");
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, el.scrollHeight));
  await shot("04-limits-end");
  await usage.locator(".scroll").evaluate((el) => el.scrollTo(0, 0));
  await page.setViewportSize({ width: 480, height: 1000 });
  await shot("07-narrow");
  await page.setViewportSize({ width: 1450, height: 1000 });
  await usage.getByLabel("Provider", { exact: true }).click();
  await page.getByRole("option", { name: "Claude Code", exact: true }).click();
  await left("My coding plan").waitFor({ state: "detached" });
  assert.equal(await left("Codex").count(), 0);
  assert.equal(await left("Claude Code").count(), 3);
  await page.keyboard.press("Escape");
  await usage.waitFor({ state: "detached" });

  await page.keyboard.press("Control+,");
  await settings.getByRole("button", { name: "Appearance", exact: true }).click();
  await settings.getByRole("button", { name: "Light", exact: true }).click();
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+u");
  await left("Codex").first().waitFor();
  await shot("08-light");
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
