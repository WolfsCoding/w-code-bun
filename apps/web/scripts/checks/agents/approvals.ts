// Run after build:web. Approvals that are remembered for a thread or a project, and Stop turn. A real
// adapter drives a fake CLI for commands, and a scripted agent calls W Code's own tools.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import assert from "node:assert/strict";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { fixture } from "@w-code/testing/fixture";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { draftOf, tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/approvals");
await mkdir(shots, { recursive: true });
const project = await fixture();
const fake = repoPath("packages/agents/src/fixtures/fake-cli.ts");
const agent = scriptedAgent();
const start = () =>
  startHost({
    ...project,
    assets: repoPath("dist"),
    run: async (input, emit) => {
      if (input.prompt.endsWith("Review two commands")) {
        const reviews = ["first", "second"].map((id) =>
          input.ask!({ id, name: "Command", detail: id + " command" }),
        );
        emit({ type: "status", value: "reasoning" });
        emit({ type: "tool", value: { id: "other", name: "Read", status: "completed" } });
        emit({ type: "text", value: "Other work finished." });
        await Promise.all(reviews);
        return agent.run({ ...input, prompt: "HOLD reviewed" }, emit);
      }
      // A new session gets the earlier messages too.
      return input.prompt.endsWith("Run the tests")
        ? runAgentWith(input, emit, [process.execPath, fake, input.provider, "command"])
        : agent.run(input, emit);
    },
  });
let host = start();
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const chat = page.locator(".agent-chat");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const card = page.getByRole("group", { name: "Approval required" });
  const button = (name: string) => card.getByRole("button", { name, exact: true });
  const idle = () => tip(page, "Stop agent").waitFor({ state: "detached" });
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  async function captureAll(name: string) {
    await capture(name + "-dark");
    const theme = (value: string) =>
      page.evaluate((value) => {
        document.querySelector<HTMLElement>(".workbench")!.dataset.theme = value;
      }, value);
    const before = await page.locator(".workbench").first().getAttribute("data-theme");
    await theme("light");
    await capture(name + "-light");
    await theme(before!);
    await page.setViewportSize({ width: 420, height: 800 });
    await page.locator(".sidebar-host").waitFor({ state: "hidden" });
    await capture(name + "-narrow");
    await page.setViewportSize({ width: 1450, height: 900 });
  }
  async function mode(name: string) {
    await page.keyboard.press("Control+Shift+A");
    await page.getByRole("menuitemradio", { name, exact: true }).click();
  }
  async function send(text: string) {
    await input.fill(text);
    await tip(page, "Send message").click();
  }
  const finished = (count: number) =>
    chat
      .getByText("First second", { exact: true })
      .nth(count - 1)
      .waitFor();

  // Progress from another tool and answering just one card must not hide a pending request.
  const review = rows("Add keyboard shortcuts");
  await review.locator(".tb-open").click();
  await send("Review two commands");
  await chat.getByText("Other work finished.", { exact: true }).waitFor();
  for (const command of ["first command", "second command"]) {
    await card.getByText(command, { exact: true }).waitFor();
    assert.equal(await review.getAttribute("data-section"), "Active");
    await button("Approve").click();
  }
  await review.and(page.locator('[data-section="Working"]')).waitFor();
  agent.release("reviewed");
  await idle();

  // The card says what a lasting answer covers. A command is that command and nothing else.
  await rows("Improve project search").locator(".tb-open").click();
  await mode("Supervised");
  await send("Run the tests");
  await card.getByText("“Always allow” covers this exact command.").waitFor();
  assert.deepEqual(await card.getByRole("button").allTextContents(), [
    ...["Approve", "Always allow this session", "Decline", "Stop turn"],
  ]);
  await captureAll("command");
  await button("Always allow this session").click();
  await finished(1);
  await idle();

  // The same command later in the thread runs unasked. Another thread still asks.
  await send("Run the tests");
  await finished(2);
  await idle();
  assert.equal(await card.count(), 0);
  await rows("Refine dark mode").locator(".tb-open").click();
  await mode("Supervised");
  await send("Run the tests");
  await card.waitFor();

  // Stop turn says no and stops the agent.
  await button("Stop turn").click();
  await card.waitFor({ state: "detached" });
  await chat.getByText("Stopped by user", { exact: true }).waitFor();
  await idle();
  assert.equal(await chat.getByText("First second", { exact: true }).count(), 0);
  await capture("cancelled");

  // Other permissions start anew.
  await rows("Improve project search").locator(".tb-open").click();
  await mode("Auto-accept edits");
  await send("Run the tests");
  await button("Decline").click();
  await finished(3);
  await idle();

  // A tool of W Code can also be allowed in the whole project.
  await mode("Supervised");
  const call = (title: string) =>
    `CALL start_thread {"title":"${title}","prompt":"SAY Written."}\nSAY Started ${title}.`;
  await send(call("Write the notes"));
  await card
    .getByText("covers every use of start_thread that stays in W Code and this folder")
    .waitFor();
  assert.deepEqual(await card.getByRole("button").allTextContents(), [
    ...["Approve", "Always allow this session", "Always allow in this project", "Decline", "Stop turn"],
  ]);
  await captureAll("tool");
  await button("Always allow in this project").click();
  await chat.getByText("Started Write the notes.", { exact: true }).waitFor();
  await idle();

  // It counts in other threads and after a restart.
  await page.waitForTimeout(400);
  await host.close();
  host = start();
  await page.goto(host.url);
  await rows("Refine dark mode").locator(".tb-open").click();
  await send(call("Check the notes"));
  await chat.getByText("Started Check the notes.", { exact: true }).waitFor();
  await idle();
  assert.equal(await card.count(), 0);

  // Settings lists it and takes it back.
  const settings = page.getByRole("dialog", { name: "Settings" });
  async function openSettings() {
    await tip(page, "Settings").click();
    await settings.getByRole("button", { name: "Tools", exact: true }).click();
  }
  await openSettings();
  const again = settings.getByRole("button", { name: /^Ask again for start_thread in / });
  await again.scrollIntoViewIfNeeded();
  await captureAll("settings");
  await again.click();
  await settings.getByText("None yet.").waitFor();
  await capture("settings-empty");
  await page.keyboard.press("Escape");
  await settings.waitFor({ state: "detached" });
  await send(call("Send the notes"));
  await button("Decline").click();
  await idle();
  assert.equal(agent.answers.at(-1)!.text, "The user declined this.");

  // An agent that is not told why gets a message after it was declined. The draft stays.
  await send(call("Send the notes"));
  await card.waitFor();
  const redirect = card.getByLabel("Send a message to decline and redirect the agent");
  await redirect.fill("SAY Kept them here.");
  await capture("redirect");
  await redirect.press("Enter");
  await chat.getByText("Kept them here.", { exact: true }).waitFor();
  await idle();
  assert.equal(agent.answers.at(-1)!.text, "The user declined this.");

  // Claude reads it with the answer. The request waits until the user stops typing, and Enter
  // brings it up instead of sending.
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const providers = { codex: true, claude: true };
    await route.fulfill({ response, json: { ...(await response.json()), providers } });
  });
  await page.reload();
  await input.click();
  await page.keyboard.press("Control+Shift+M");
  await page.getByRole("dialog", { name: "Choose model" }).waitFor();
  await page.keyboard.press("Control+Shift+ArrowDown");
  await page.keyboard.press("Control+1");
  await page.keyboard.press("Escape");
  await send("Run the tests");
  await input.click();
  await page.keyboard.type("Then");
  await rows("Refine dark mode").getByText("Approval", { exact: true }).waitFor();
  assert.equal(await card.count(), 0);
  await page.keyboard.press("Enter");
  await card.waitFor();
  await capture("feedback");
  const feedback = card.getByLabel("Send feedback to decline this request");
  await feedback.fill("Use pnpm");
  const answered = page.waitForRequest("**/api/respond");
  await feedback.press("Enter");
  assert.deepEqual((await answered).postDataJSON()[2], { allow: false, feedback: "Use pnpm" });
  await idle();
  assert.equal(await draftOf(input), "Then");
  assert.deepEqual(errors, []);
  console.log("Approvals verified. Screenshots in " + shots);
} catch (error) {
  await browser
    .contexts()[0]
    ?.pages()[0]
    ?.screenshot({ path: join(shots, "failure.png") });
  console.log(agent.answers.slice(-4), errors);
  throw error;
} finally {
  await browser.close();
  await host.close();
  await rm(project.profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(
    () => {},
  );
}
