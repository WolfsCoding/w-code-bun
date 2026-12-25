// Run after build:web. Handing a thread to another provider: what the new agent is told, the
// line in the timeline, and the session that is kept when nothing was sent in between. A fake
// takes the runs. No provider is contacted.
// Screenshots go to the folder given, or artifacts/handoff.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { startHost } from "@w-code/server";
import type { RunInput } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/handoff");
await mkdir(shots, { recursive: true });
const project = await fixture();
const models: Record<string, object[]> = {
  codex: [{ id: "gpt-6.3-astra", name: "GPT-6.3-Astra", efforts: [] }],
  claude: [{ id: "claude-opus-5-6", name: "Opus 5.6", efforts: [] }],
};
const runs: RunInput[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    runs.push(input);
    emit({ type: "session", value: input.sessionId ?? `${input.provider}-${runs.length}` });
    const step = { id: "test", name: "Command", detail: "bun test", exitCode: 1 };
    emit({ type: "tool", value: { ...step, output: "2 tests failed", status: "failed" } });
    const long = input.prompt.includes("everything") ? "\n\n" + "All of it. ".repeat(6500) : "";
    emit({ type: "text", value: `Answer ${runs.length}.${long}` });
  },
});
const browser = await chromium.launch();
const errors: string[] = [];
async function open(colorScheme: "dark" | "light") {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce", colorScheme });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const json = await response.json();
    json.providers = { codex: true, claude: true };
    if (colorScheme === "light") json.state.theme = "light";
    await route.fulfill({ response, json });
  });
  await page.route("**/api/models", (route) =>
    route.fulfill({ json: models[route.request().postDataJSON()[0]] ?? [] }),
  );
  await page.goto(host.url);
  await page.getByLabel("Message agent").waitFor();
  return page;
}
try {
  const page = await open("dark");
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const lines = chat.locator(".chat-divider");
  const picker = page.getByRole("dialog", { name: "Choose model" });
  async function send(text: string) {
    const answer = `Answer ${runs.length + 1}.`;
    await input.fill(text);
    await input.press("Enter");
    await chat.locator(".answer").getByText(answer).waitFor();
    await chat.getByRole("button", { name: "Stop agent", exact: true }).waitFor({ state: "detached" });
    return runs.at(-1)!;
  }
  async function pick(provider: string, model: string) {
    await chat.locator("button.model").click();
    await picker.getByRole("toolbar", { name: "Providers" }).getByLabel(provider).click();
    await picker.getByRole("option", { name: model }).click();
    await page.keyboard.press("Escape");
    await picker.waitFor({ state: "detached" });
  }
  async function shot(on: typeof page, name: string) {
    await on.mouse.move(2, 2);
    await on.evaluate(() => document.fonts.ready);
    await on.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  }

  await page.keyboard.press("Control+n");
  await page.getByText(/^What should we build in/).waitFor();
  await send("Fix the login");
  assert.equal(await lines.count(), 0);

  // Looking at another provider and going back costs nothing.
  await pick("Claude", "Opus 5.6");
  await lines.getByText("Context handoff pending").waitFor();
  await shot(page, "pending");
  await pick("Codex", "GPT-6.3-Astra");
  await lines.waitFor({ state: "detached" });
  const kept = await send("Now everything");
  assert.equal(kept.sessionId, "codex-1");
  assert.equal(kept.prompt, "Now everything");

  // The new agent gets the request, what the command printed and the end, and hears what is missing.
  await pick("Claude", "Opus 5.6");
  const handed = await send("Go on");
  assert.equal(handed.sessionId, undefined);
  assert.match(handed.prompt, /^Earlier conversation for context:\n/);
  assert.match(
    handed.prompt,
    /\n\nuser: Fix the login\n\ncommand \(exit code 1\): bun test\n2 tests failed\n\n/,
  );
  assert.match(handed.prompt, /\n\nuser: Now everything\n\n/);
  assert.match(handed.prompt, /Left out for length, whole or in part: messages 3\. .*read_thread/);
  assert.ok(handed.prompt.endsWith("\n\nCurrent request:\nGo on"));
  assert.ok(handed.prompt.length < 66_000);
  assert.equal(await lines.count(), 1);
  assert.equal(
    await lines.innerText().then((text) => text.replace(/\s+/g, " ")),
    "Context handoff GPT-6.3-Astra Opus 5.6",
  );

  // Its own session goes on from there, and the line stays after a reload.
  assert.equal((await send("And then")).prompt, "And then");
  assert.equal(await lines.count(), 1);
  await page.reload();
  await lines.getByText("Context handoff").waitFor();
  await lines.scrollIntoViewIfNeeded();
  await shot(page, "dark");
  await page.setViewportSize({ width: 640, height: 900 });
  await page.keyboard.press("Control+b");
  await lines.scrollIntoViewIfNeeded();
  await shot(page, "narrow");
  await page.close();

  const light = await open("light");
  const line = light.locator(".chat-divider");
  await line.scrollIntoViewIfNeeded();
  await shot(light, "light");

  assert.deepEqual(errors, []);
  console.log("A switch hands the conversation over and says so.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
