// Run after build:web. The goal of a thread above its message box, and edits in the timeline with
// the lines they changed, which open their diff. A scripted agent stands in for Codex and writes
// the files itself. Screenshots go to the folder given, or artifacts/goal-and-edits.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { lightMode } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import type { AgentGoal, ToolStep } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";
import { textPatch } from "@w-code/workspace/textPatch";

const shots = resolve(process.argv[2] ?? "artifacts/goal-and-edits");
await mkdir(shots, { recursive: true });
const project = await fixture();
// Only a Git repository records what a turn changed.
for (const args of [
  ["init", "-q", "-b", "main"],
  ["add", "-A"],
])
  assert.equal(Bun.spawnSync(["git", ...args], { cwd: join(project.profile, "orbit") }).exitCode, 0);
const objective = "Make every search find tags, and keep the tests green";
const prompts: string[] = [];
const { promise: held, resolve: finish } = Promise.withResolvers<void>();
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, send) => {
    prompts.push(input.prompt);
    const goal = (status?: AgentGoal["status"]) =>
      send({ type: "goal", value: status ? { objective, status } : null });
    const say = (value: string) => send({ type: "text", value, startsMessage: true });
    const edit = async (id: string, path: string, text: string, added: number, removed: number) => {
      const step: ToolStep = { id, name: "Edit", detail: path, status: "running" };
      send({ type: "tool", value: step });
      const file = Bun.file(join(input.cwd, path));
      const patch = textPatch(path, await file.text(), text);
      await file.write(text);
      send({ type: "patches", value: { step: id, files: [{ path, status: "M", patch }] } });
      const changes = [{ path, kind: "update", added, removed }];
      send({ type: "tool", value: { ...step, status: "completed", changes } });
    };
    send({ type: "session", value: "s" });
    if (input.prompt.endsWith("Hello")) say("Hi.");
    else if (input.prompt === "/goal clear") {
      goal();
      say("Goal cleared: " + objective);
    } else if (input.prompt === "/goal resume") {
      goal("active");
      say("Goal resumed: " + objective);
      goal("complete");
    } else if (input.prompt.startsWith("/goal")) {
      say("Goal set: " + objective);
      goal("active");
      await new Promise((stopped) => input.signal.addEventListener("abort", stopped, { once: true }));
      goal("paused");
      throw Error("Stopped");
    } else {
      await edit("1", "src/search.ts", "export const search = 1;\nexport const tags = 2;\n", 2, 26);
      await edit("2", "src/project.ts", "export type Project = { tags: string[] };\n", 1, 4);
      // The diffs are there before the turn is over.
      await held;
      say("Both files are changed.");
    }
    send({ type: "status", value: "done" });
  },
});

const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({
    viewport: { width: 1450, height: 900 },
    colorScheme: "dark",
    locale: "en-US",
  });
  page.setDefaultTimeout(6000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  const input = page.getByLabel("Message agent");
  const banner = chat.locator(".chat-goal");
  const shot = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function send(text: string) {
    await input.fill(text);
    await input.press("Enter");
  }

  await page.locator(".threadbar").getByRole("button", { name: "Improve project search" }).click();
  await input.waitFor();
  assert.equal(await banner.count(), 0);
  await send("Hello");
  await chat.getByText("Hi.", { exact: true }).waitFor();
  await send("/goal " + objective);
  await banner.getByText("Pursuing goal").waitFor();
  await banner.getByText(objective).waitFor();
  assert.equal(await banner.getByRole("button").count(), 0);
  await shot("goal-running");
  await chat.getByRole("button", { name: "Stop agent", exact: true }).click();
  await banner.getByText("Goal paused").waitFor();
  await shot("goal-paused");

  // It survives a reload, and its buttons leave the draft alone.
  await lightMode(page);
  await banner.getByText("Goal paused").waitFor();
  await input.fill("My unsent draft");
  await banner.getByRole("button", { name: "Resume" }).click();
  await banner.getByText("Goal complete").waitFor();
  assert.equal(await banner.getByRole("button", { name: "Resume" }).count(), 0);
  await shot("goal-complete-light");
  await banner.getByRole("button", { name: "Clear" }).click();
  await banner.waitFor({ state: "detached" });
  assert.deepEqual(prompts.slice(2), ["/goal resume", "/goal clear"]);
  assert.equal(await input.innerText(), "My unsent draft");

  // Each edit says how much it changed and opens to its own diff, also while the agent works.
  await send("Change both files");
  const reply = chat.locator(".chat-agent").last();
  const second = reply.locator(".chat-step").filter({ hasText: "src/project.ts" });
  const inline = second.locator(".chat-diff").getByText("tags: string[]").first();
  await reply.locator('.chat-tool-group > [data-live="true"]').getByText("project.ts").waitFor();
  await reply.locator(".chat-tool-group > summary").click();
  await second.locator("summary").click();
  await second.getByLabel("1 added, 4 removed").waitFor();
  await inline.waitFor();
  // What the turn locks keeps its color.
  const model = chat.locator(".compose-tools .model");
  assert(await model.isDisabled());
  assert.equal(await model.evaluate((button) => getComputedStyle(button).opacity), "1");
  await shot("edits-running-light");
  finish();
  await chat.getByText("Both files are changed.").waitFor();

  // The reply has no separate file list. Each edit opens to counts and a link to its diff.
  await reply.getByText(/^Worked/).waitFor();
  assert.equal(await reply.getByText("2 files changed").count(), 0);
  await shot("edits-light");
  await page.reload();
  await reply.getByText(/^Worked/).click();
  await reply.locator(".chat-tool-group > summary").click();
  await second.locator("summary").click();
  await second.getByLabel("1 added, 4 removed").waitFor();
  assert.equal(await second.locator(".chat-diff").count(), 0);
  await shot("edit-details-light");
  await second.getByRole("button", { name: "Open diff" }).click();
  const review = page
    .getByRole("region", { name: "Turn history" })
    .getByRole("article", { name: "src/project.ts", exact: true });
  await review.getByRole("button", { expanded: false }).click();
  await review.getByText("tags: string[]").first().waitFor();
  await shot("edit-diff-light");
  await page.getByRole("button", { name: "Close diff" }).click();
  await review.waitFor({ state: "detached" });
  // Opting in to inline diffs still opens all edits with their patches.
  await page.evaluate(() =>
    fetch("/api/preferences", {
      method: "POST",
      headers: { authorization: "Bearer " + sessionStorage.getItem("session") },
      body: JSON.stringify(["device", { chatDiffs: true }]),
    }),
  );
  await page.reload();
  await reply.getByText(/^Worked/).click();
  await reply.locator(".chat-tool-group > summary").click();
  await reply.getByLabel("2 added, 26 removed").waitFor();
  const firstDiff = reply.locator(".chat-diff").first();
  await firstDiff.scrollIntoViewIfNeeded();
  await firstDiff.getByText("const search = 1").waitFor();
  await second.locator(".chat-diff").scrollIntoViewIfNeeded();
  await inline.waitFor();
  await shot("diffs-light");
  await page.setViewportSize({ width: 480, height: 800 });
  await page.locator(".threadbar").waitFor({ state: "hidden" });
  assert.ok(await chat.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await second.scrollIntoViewIfNeeded();
  await shot("edits-narrow");
  assert.deepEqual(errors, []);
  console.log("Goal and edits checked. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5 });
}
