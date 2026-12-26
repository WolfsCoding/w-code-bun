import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "@w-code/server";
import { runAgentWith, type RunInput } from "@w-code/agents";
import { buildArgs } from "@w-code/agents/fixtures/args";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

// Run after build:web. The real adapters drive fake CLIs that ask as Codex and Claude do. No
// provider is contacted.
const project = await fixture();
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const runs: { input: RunInput; args: string[]; approvals: number }[] = [];
const host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: async (input, emit) => {
    const run = { input, args: buildArgs(input), approvals: 0 };
    runs.push(run);
    const ask: RunInput["ask"] = (request) => {
      run.approvals++;
      return input.ask!(request);
    };
    await runAgentWith({ ...input, ask }, emit, [process.execPath, fake, input.provider, "command"]);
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
  await page.goto(host.url);
  const chat = page.locator(".agent-chat");
  // The composer with the room above it that the popup opens into.
  const capture = async (name: string, target = chat.locator(".chat-compose"), above = 150) => {
    if (!shots) return;
    await page.waitForTimeout(200);
    const box = (await target.boundingBox())!;
    await page.screenshot({
      path: join(shots, name + ".png"),
      clip: { ...box, y: box.y - above, height: box.height + above },
    });
  };
  const title = (name: string) => tip(page, name);
  const trigger = title("Permissions");
  const menu = page.getByRole("menu", { name: "Permissions" });
  const modes = menu.getByRole("menuitemradio");
  const shown = menu.locator(".chat-permission-shown");
  const input = page.getByLabel("Message agent");
  const approval = chat.getByRole("group", { name: "Approval required", exact: true });
  const checked = () => menu.locator('[aria-checked="true"]').getAttribute("aria-label");
  const claudeOff = "Hooks, /goal and this project's own MCP servers are off in this mode.";
  const labels = ["Supervised", "Auto-accept edits", "Auto", "Full access"];

  // A new thread opens in the default mode, Full access.
  await chat.waitFor();
  await page.keyboard.press("Control+N");
  await trigger.waitFor();
  assert.equal((await trigger.textContent())?.trim(), "Full access");
  assert.equal(await trigger.getAttribute("aria-label"), "Permissions: Full access");
  assert.equal(await trigger.getAttribute("aria-keyshortcuts"), "Control+Shift+A");
  const composer = (await chat.locator(".composer").boundingBox())!;
  assert((await trigger.boundingBox())!.y >= composer.y + composer.height);
  await capture("trigger", chat.locator(".chat-context"));

  // The popup: a heading, four icon segments, and the name and description of the shown mode.
  await trigger.click();
  await menu.waitFor();
  assert.equal(await menu.locator(".chat-permissions-title").textContent(), "Permissions");
  assert.deepEqual(await modes.evaluateAll((items) => items.map((item) => item.ariaLabel)), labels);
  assert.equal(await checked(), "Full access");
  assert.equal(await shown.locator("span").textContent(), "Full access");
  assert.deepEqual(await shown.locator("small").allTextContents(), [
    "Allow commands and edits without prompts.",
    "",
  ]);
  assert.equal((await menu.boundingBox())!.width, 288);
  const below = (await trigger.boundingBox())!;
  const popup = (await menu.boundingBox())!;
  assert.ok(popup.y + popup.height <= below.y, "The popup opens upward from its trigger");
  assert.ok(
    Math.abs(popup.x + popup.width - below.x - below.width) < 12,
    "aligned to the trigger's end",
  );
  await capture("menu");

  // Hover previews a mode without picking it, and the popup keeps its size.
  for (const [i, label] of labels.entries()) {
    await modes.nth(i).hover();
    assert.equal(await shown.locator("span").textContent(), label);
    assert.equal(await shown.locator("span").getAttribute("class"), i === 3 ? "current" : null);
    assert.equal((await menu.boundingBox())!.height, popup.height);
  }
  await modes.nth(1).hover();
  await capture("menu-preview");
  await page.mouse.move(0, 0);
  assert.equal(await shown.locator("span").textContent(), "Full access");

  // The popup says what of the user's Codex setup a mode leaves out.
  await modes.nth(0).hover();
  assert.deepEqual(await shown.locator("small").allTextContents(), [
    "Ask before file changes and before commands that change anything.",
    "Hooks, plugins, apps and notify commands of your Codex setup are off in this mode.",
  ]);
  await capture("menu-codex-supervised");

  // Codex, Supervised: it asks before the command and goes on with the answer.
  await modes.nth(0).click();
  await menu.waitFor({ state: "detached" });
  await input.fill("Run the tests");
  await title("Send message").click();
  await approval.getByText("Approval required", { exact: true }).waitFor();
  assert.equal(await approval.locator("pre").textContent(), "bun test");
  await capture("codex-approval");
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  await chat.getByText("First second", { exact: true }).waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  assert.equal(runs[0].input.access, "approval-required");
  assert.equal(runs[0].approvals, 1);

  // Only the model picker shows the mode after the first turn.
  assert.equal(await trigger.count(), 0);
  assert.equal(await chat.locator(".chat-permission").count(), 0);
  await title("Select agent and model").click();
  await page
    .getByRole("dialog", { name: "Choose model" })
    .getByRole("button", { name: "Permissions: Supervised" })
    .waitFor();
  await page.keyboard.press("Escape");

  // Codex, Full access: the same command runs and nothing is asked.
  await page.keyboard.press("Control+Shift+A");
  await modes.nth(3).click();
  await menu.waitFor({ state: "detached" });
  await input.fill("Run the tests");
  await title("Send message").click();
  await chat.getByText("First second", { exact: true }).nth(1).waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  assert.equal(runs[1].input.access, "full-access");
  assert.equal(runs[1].approvals, 0);
  assert.equal(await trigger.count(), 0);
  // Another mode goes on in the same session, which needs no copy of the conversation.
  assert.equal(runs[1].input.sessionId, "thread-1");
  assert.equal(runs[1].input.prompt, "Run the tests");

  // Keyboard: the shortcut opens the popup on the current mode, arrows move, Enter picks.
  await title("Select agent and model").click();
  await title("Claude Code").click();
  await page.getByRole("option", { name: "Opus 5.5" }).click();
  await page.keyboard.press("Escape");
  await page.keyboard.press("Control+Shift+A");
  await menu.waitFor();
  assert.equal(await page.evaluate(() => document.activeElement?.ariaLabel), "Full access");
  assert.equal(
    await modes
      .nth(0)
      .getAttribute("aria-describedby")
      .then((id) => page.locator(`[id="${id}"]`).textContent()),
    "Ask before file changes and before commands that change anything. " + claudeOff,
  );
  await page.keyboard.press("ArrowLeft");
  assert.equal(await page.evaluate(() => document.activeElement?.ariaLabel), "Auto");
  assert.equal(await shown.locator("span").textContent(), "Auto");
  await page.keyboard.press("Home");
  assert.equal(await shown.locator("span").textContent(), "Supervised");
  assert.deepEqual(await shown.locator("small").allTextContents(), [
    "Ask before file changes and before commands that change anything.",
    claudeOff,
  ]);
  await capture("menu-keyboard");
  await page.keyboard.press("Enter");
  await menu.waitFor({ state: "detached" });
  assert.equal(await page.evaluate(() => document.activeElement?.ariaLabel), "Message agent");

  // Supervised: Claude asks before the command, with no confirmation before the send.
  await input.fill("Run the tests");
  await page.keyboard.press("Enter");
  await approval.getByText("Approval required", { exact: true }).waitFor();
  assert.equal(await approval.locator("pre").textContent(), "bun test");
  assert.equal(await page.getByText("Allow once").count(), 0);
  await capture("supervised-approval");
  await approval.getByRole("button", { name: "Approve", exact: true }).click();
  await chat.getByText("First second", { exact: true }).nth(2).waitFor();
  await input.waitFor();
  const supervised = runs.at(-1)!;
  assert.equal(supervised.input.access, "approval-required");
  assert.equal(supervised.approvals, 1);
  assert.match(supervised.args.join(" "), /--permission-mode manual --permission-prompt-tool stdio/);
  assert.match(supervised.args.join(" "), /--managed-settings-in-initialize/);

  // Full access: the same command runs and nothing is asked.
  await page.keyboard.press("Control+Shift+A");
  await modes.nth(3).click();
  await menu.waitFor({ state: "detached" });
  await input.fill("Run the tests again");
  await page.keyboard.press("Enter");
  await chat.getByText("First second", { exact: true }).nth(3).waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  const full = runs.at(-1)!;
  assert.equal(full.input.access, "full-access");
  assert.equal(full.approvals, 0);
  assert.ok(full.input.sessionId);
  assert.equal(full.input.prompt, "Run the tests again");
  assert.equal(await approval.count(), 0);
  assert.match(full.args.join(" "), /--permission-mode bypassPermissions/);
  await capture("full-access-no-approval", chat);

  // Settings > Threads > New threads > Permissions sets the mode of the next new thread.
  await title("Settings").click();
  const settings = page.getByRole("dialog", { name: "Settings" });
  await settings.getByRole("button", { name: "Threads", exact: true }).click();
  const preference = settings.getByLabel("Permissions", { exact: true });
  assert.equal(await preference.getAttribute("value"), "full-access");
  await preference.click();
  assert.deepEqual(await page.getByRole("option").allTextContents(), labels);
  await page.getByRole("option", { name: "Supervised", exact: true }).click();
  assert.equal(await preference.getAttribute("value"), "approval-required");
  await capture("settings", settings.locator("#pref-defaultAccess"));
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+N");
  await page.getByText(/^What should we build in/).waitFor();
  assert.equal((await trigger.textContent())?.trim(), "Supervised");
  await capture("new-thread-default");
  await title("Settings").click();
  await settings.getByRole("button", { name: "Threads", exact: true }).click();
  await settings.getByRole("button", { name: "Reset Permissions", exact: true }).click();
  await settings.getByRole("button", { name: "Close", exact: true }).click();
  await page.keyboard.press("Control+N");
  await page.waitForFunction(
    () => document.querySelector(".chat-permission")?.textContent?.trim() === "Full access",
  );
  assert.deepEqual(errors, []);
  console.log("Permission modes verified.");
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true });
}
