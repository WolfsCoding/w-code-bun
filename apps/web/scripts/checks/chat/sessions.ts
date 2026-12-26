// Run after build:web. What the agent still knows after a rewind in Codex. The real adapter
// drives a fake Codex that answers with the turns of its session. No provider is contacted.
// Screenshots go to the folder given, or artifacts/sessions.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import { runAgentWith, type RunInput } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/sessions");
await mkdir(shots, { recursive: true });
const project = await fixture();
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const env = { FAKE_CODEX_SESSIONS: join(project.profile, "codex-sessions.json") };
const runs: RunInput[] = [];
const host = startHost({
  database: project.database,
  assets: repoPath("dist"),
  run: (input, emit) => {
    runs.push(input);
    const command = [process.execPath, fake, input.provider, "remember"];
    return runAgentWith(input, emit, { command, env });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = { ...(await response.json()), providers: { codex: true, claude: true } };
    await route.fulfill({ response, json });
  });
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const stop = chat.getByRole("button", { name: "Stop agent", exact: true });
  const dialog = page.locator("dialog.wc-confirm");
  async function shot(name: string) {
    await page.mouse.move(2, 2);
    await page.evaluate(() => document.fonts.ready);
    await page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }
  async function send(text: string, answer: string) {
    await input.fill(text);
    await input.press("Enter");
    await chat.locator(".answer").getByText(answer, { exact: true }).waitFor();
    if (answer !== "Waiting") await stop.waitFor({ state: "detached" });
  }
  async function rewind(text: string, says: string) {
    const row = chat.locator(".chat-user").filter({ hasText: text }).last();
    await row.scrollIntoViewIfNeeded();
    await row.hover();
    await row.getByLabel("Rewind Conversation", { exact: true }).click();
    await dialog.getByText(says, { exact: false }).waitFor();
    await shot("rewind-" + text);
    await dialog.getByRole("button", { name: "Rewind and Keep Files" }).click();
    await dialog.waitFor({ state: "detached" });
  }

  await page.goto(host.url);
  await input.waitFor();
  await page.keyboard.press("Control+n");
  await page.getByText(/^What should we build in/).waitFor();
  await send("alpha", "Remembers: nothing");
  await send("beta", "Remembers: alpha");
  await send("gamma", "Remembers: alpha, beta");
  const { sessionId } = runs.at(-1)!;
  assert.ok(sessionId);

  // The session itself goes back, so nothing is sent as text and the later turns are gone.
  await rewind("beta", "from the conversation and provider history");
  await send("delta", "Remembers: alpha");
  assert.equal(runs.at(-1)!.sessionId, sessionId);
  assert.ok(runs.at(-1)!.resumeSessionAt);
  assert.equal(runs.at(-1)!.prompt, "delta");
  await send("epsilon", "Remembers: alpha, delta");
  assert.equal(runs.at(-1)!.resumeSessionAt, undefined);

  // A stopped turn can be the last one that stays.
  await send("wait for me", "Waiting");
  await stop.click();
  await stop.waitFor({ state: "detached" });
  await send("zeta", "Remembers: alpha, delta, epsilon, wait for me");
  await rewind("zeta", "from the conversation and provider history");
  await send("eta", "Remembers: alpha, delta, epsilon, wait for me");
  await shot("codex-rewound");

  assert.deepEqual(errors, []);
  console.log("Codex keeps its session after a rewind.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
