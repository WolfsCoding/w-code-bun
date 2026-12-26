// Run after build:web. An agent shows the user a message before its turn ends. It stands in the
// thread in place of the tool call, live and afterwards, under every tool call setting.
// The agent is scripted. Screenshots go to the folder given.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { chromium } from "playwright";
import { startHost } from "@w-code/server";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { choose, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/agent-messages");
await mkdir(shots, { recursive: true });
const project = await fixture();
const agent = scriptedAgent();
const host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const row = page.locator(".threadbar [data-thread]").filter({ hasText: "Improve project search" });
  const chat = page.locator(".chat-log");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function inSettings(section: string, change: () => Promise<unknown>) {
    await page.keyboard.press("Control+,");
    await button(section).click();
    await change();
    await button("Close").click();
    await settings.waitFor({ state: "detached" });
  }

  await row.locator(".tb-open").click();
  const message = [
    "### Draft of the reply",
    "",
    "The search now **ignores accents**, so `cafe` finds `café`.",
    "",
    "```ts",
    'const plain = (text: string) => text.normalize("NFD");',
    "```",
    "",
    "- Names and tags both match",
    "- Nothing changes for exact matches",
  ].join("\n");
  await input.fill(
    [
      "RAN git status => clean",
      "CALL send_to_user " + JSON.stringify({ message }),
      "HOLD answer",
      "RAN bun test => 12 pass",
      "SAY Shall I send the draft above?",
    ].join("\n"),
  );
  await tip(page, "Send message").click();

  // It is there in full while the turn still runs, and the agent still counts as working.
  const draft = chat.getByRole("heading", { name: "Draft of the reply" });
  await draft.waitFor();
  await chat.getByText("Thinking", { exact: true }).waitFor();
  assert.equal(await chat.getByText("send_to_user").filter({ hasNotText: "CALL" }).count(), 0);
  await shot("live");

  agent.release("answer");
  await chat.getByText("Shall I send the draft above?", { exact: true }).last().waitFor();
  await row.locator('[data-status="Working"]').waitFor({ state: "detached" });
  // The work before and after it folds. The message does not.
  const folds = chat.locator("details.chat-work");
  await folds.nth(1).waitFor();
  assert.equal(await folds.getByRole("heading", { name: "Draft of the reply" }).count(), 0);
  assert.ok(await draft.isVisible());
  await shot("done");

  await inSettings("Chat", () =>
    choose(settings.getByLabel("Tool calls in chat", { exact: true }), "zen"),
  );
  assert.ok(await draft.isVisible());
  await inSettings("Appearance", () => button("Light").click());
  await page.locator('.workbench[data-theme="light"]').waitFor();
  await shot("light");
  await page.setViewportSize({ width: 420, height: 900 });
  await page.keyboard.press("Control+b");
  await shot("narrow");
  await page.keyboard.press("Control+b");
  await page.setViewportSize({ width: 1450, height: 900 });

  await page.reload();
  await draft.waitFor();
  await draft.click();
  await page.keyboard.press("Control+f");
  await page.getByRole("textbox", { name: "Find in thread" }).fill("exact matches");
  // Once in the prompt and once in the message.
  await page
    .getByRole("search", { name: "Find in thread" })
    .getByText(/^\d\/2$/)
    .waitFor();
  assert.deepEqual(errors, []);
  console.log("Agent messages verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(agent.answers.slice(-3), errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
