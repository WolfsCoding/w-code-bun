import { chromium } from "playwright";
import { join, resolve } from "node:path";
import { mkdir, rm } from "node:fs/promises";
import assert from "node:assert/strict";
import { startHost } from "../packages/host";
import { fixture } from "./fixture";
import type { Job, State } from "../packages/protocol";
import type { ChatMessage } from "../apps/workbench/chat/work";

const project = await fixture();
await mkdir(join(project.root, ".agents/skills/search"), { recursive: true });
await Bun.write(join(project.root, ".agents/skills/search/SKILL.md"), "Check search behavior.");
const shots = process.argv[2];
if (shots) await mkdir(shots, { recursive: true });
const calls: Job[] = [];
const echo = "List the search fields";
const textOnly = "Project names and tags.";
const noActivity = "Return only the field count";
let finish = () => {};
const host = startHost({
  ...project,
  assets: resolve("dist"),
  run: async (input, emit) => {
    const { prompt, ask, signal } = input;
    if (prompt.endsWith(noActivity)) {
      emit({ type: "text", value: "Two fields." });
      return;
    }
    emit({ type: "session", value: "test-session" });
    emit({ type: "status", value: "running" });
    if (prompt.endsWith(echo)) {
      emit({ type: "text", value: textOnly });
      await new Promise<void>((done) => {
        finish = done;
        signal.addEventListener("abort", () => done(), { once: true });
      });
    } else if (prompt.includes("Review the update")) {
      const answer = await ask!({
        id: "question",
        name: "AskUserQuestion",
        detail: "",
        questions: [
          {
            question: "Which fields should match?",
            options: [{ label: "Names and tags" }, { label: "Names only" }],
          },
        ],
      });
      assert.equal(answer.answers?.["Which fields should match?"], "Names and tags");
      const decision = await ask!({
        id: "change",
        name: "Edit",
        detail: "src/search.ts\n\n- const term = query;\n+ const term = query.trim().toLowerCase();",
      });
      assert.equal(decision.allow, true);
      emit({
        type: "tool",
        value: {
          id: "edit",
          name: "Edit",
          status: "completed",
          detail: "src/search.ts",
          changes: [{ path: "src/search.ts", kind: "update" }],
        },
      });
      emit({
        type: "text",
        value:
          "Updated " +
          String.fromCharCode(96) +
          "src/search.ts" +
          String.fromCharCode(96) +
          " to trim the query and match both names and tags.",
      });
      emit({ type: "usage", value: { input: 120, output: 46 } });
    } else if (prompt.endsWith("Check the search tests") || prompt.endsWith("Stop here")) {
      emit({
        type: "tool",
        value: { id: "run", name: "Command", detail: "bun test src/search.test.ts", status: "running" },
      });
      emit({ type: "text", value: "Checking the search tests." });
      await new Promise<void>((done, fail) => {
        finish = done;
        signal.addEventListener("abort", () => fail(Error("Stopped")), { once: true });
      });
      emit({
        type: "tool",
        value: {
          id: "run",
          name: "Command",
          detail: "bun test src/search.test.ts",
          output: "8 passed, 0 failed",
          status: "completed",
        },
      });
      emit({ type: "text", value: " All eight passed." });
    } else emit({ type: "text", value: "Done with this follow-up." });
    emit({ type: "status", value: "done" });
  },
});
const browser = await chromium.launch();
try {
  const page = await browser.newPage({ viewport: { width: 1550, height: 824 } });
  page.setDefaultTimeout(4500);
  const errors: string[] = [];
  page.on("pageerror", (error) => {
    if (error.message !== "Canceled") errors.push(error.message);
  });
  await page.route("**/api/init", async (route) => {
    const response = await route.fetch();
    const data = await response.json();
    await route.fulfill({ response, json: { ...data, providers: { codex: true, claude: true } } });
  });
  await page.route("**/api/run", async (route) => {
    calls.push(route.request().postDataJSON());
    await route.continue();
  });
  const title = (name: string) => page.getByTitle(name, { exact: true });
  const txt = (name: string) => page.getByText(name, { exact: true });
  const input = page.getByLabel("Message agent");
  const chat = page.locator(".agent-chat");
  async function capture(name: string) {
    if (!shots) return;
    await page.mouse.move(1, 1);
    await page.evaluate(() => document.fonts.ready);
    await page.waitForTimeout(170);
    await page.screenshot({ path: join(shots, name + ".png") });
  }
  await page.goto(host.url);
  await txt("What happens when the query is empty?").waitFor();
  assert.equal(await chat.locator(".chat-work").count(), 0, "Legacy answers have no activity");
  await page.waitForTimeout(450);
  await capture("conversation");
  const bubble = page.locator(".chat-bubble").first();
  assert.deepEqual(
    await bubble.evaluate((node) => {
      const style = getComputedStyle(node);
      return [style.fontSize, style.borderRadius, style.padding, style.backgroundColor, style.maxWidth];
    }),
    ["13px", "14px", "8px 10px", "rgb(43, 45, 48)", "80%"],
  );
  await page.keyboard.press("Control+n");
  await txt("What should we build in orbit?").waitFor();
  await capture("draft");
  const prompt = "Can you make search ignore case and extra spaces? Include tags in the results too.";
  await input.fill(prompt);
  await capture("composer");
  const send = title("Send message");
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".agent-chat .submit")!).backgroundColor ===
      "rgb(96, 69, 255)",
  );
  assert.equal(await send.evaluate((b) => getComputedStyle(b).backgroundColor), "rgb(96, 69, 255)");
  assert.equal(await input.evaluate((b) => getComputedStyle(b).fontSize), "14px");
  assert.equal(
    await page.locator(".composer").evaluate((b) => getComputedStyle(b).borderColor.includes("0.09")),
    true,
  );
  await send.hover();
  await page.waitForFunction(
    () =>
      getComputedStyle(document.querySelector(".agent-chat .submit")!).backgroundColor ===
      "rgb(115, 90, 255)",
  );
  assert.equal(await send.evaluate((b) => getComputedStyle(b).backgroundColor), "rgb(115, 90, 255)");
  await input.fill("@sea");
  await page.getByRole("option", { name: /src\/search.ts/ }).waitFor();
  await capture("mentions");
  await input.press("Tab");
  await title("Remove attachment · src/search.ts").waitFor();
  await input.fill("Check @src/search.ts");
  await input.press("Escape");
  await page.waitForTimeout(370);
  await page.reload();
  await title("Remove attachment · src/search.ts").waitFor();
  assert.equal(await input.inputValue(), "Check @src/search.ts");
  await title("Remove attachment · src/search.ts").click();
  await title("Attach files").click();
  await page
    .getByLabel("Choose files")
    .setInputFiles({ name: "notes.md", mimeType: "text/plain", buffer: Buffer.from("Search tags") });
  await title("Remove attachment · notes.md").waitFor();
  await input.fill("$sea");
  await page.getByRole("option", { name: /\$search/ }).waitFor();
  await input.press("Enter");
  await title("Remove attachment · .agents/skills/search/SKILL.md").waitFor();
  await title("Attach files").click();
  await page.getByLabel("Choose files").setInputFiles({
    name: "sample.png",
    mimeType: "image/png",
    buffer: Buffer.from(
      "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mNk+A8AAQUBAScY42YAAAAASUVORK5CYII=",
      "base64",
    ),
  });
  await title("Remove attachment · sample.png").waitFor();
  await input.fill("/plan");
  await input.press("Enter");
  await title("Exit plan mode").waitFor();
  await input.fill("Outline improvements");
  await input.press("Shift+Enter");
  assert((await input.inputValue()).endsWith("\n"));
  await input.press("Enter");
  await txt("Done with this follow-up.").waitFor();
  assert.equal(calls[0].access, "read-only");
  assert.match(calls[0].prompt, /Check search behavior/);
  assert.equal(calls[0].images?.length, 1);
  assert.match(calls[0].prompt, /Plan only[\s\S]*Search tags/);
  await title("Exit plan mode").click();
  await input.fill("Check the search tests");
  await input.press("Enter");
  await txt("Checking the search tests.").waitFor();
  await input.fill("Summarize the results");
  await input.press("Enter");
  await txt("1 queued").waitFor();
  await input.fill("Keep this draft");
  await capture("queue");
  finish();
  await page.locator(".answer").filter({ hasText: "All eight passed." }).waitFor();
  await txt("Summarize the results").waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  assert.equal(calls[2].prompt, "Summarize the results");
  assert.equal(calls[2].sessionId, "test-session");
  assert.equal(await input.inputValue(), "Keep this draft");
  const command = chat.locator(".chat-agent").filter({ hasText: "All eight passed." });
  await command.locator(".chat-work > summary").click();
  await command.locator(".chat-step > summary").click();
  await command.locator("pre").filter({ hasText: "8 passed, 0 failed" }).waitFor();
  await command.locator(".chat-work > summary").click();
  await input.fill("Stop here");
  await input.press("Enter");
  await txt("Checking the search tests.").waitFor();
  await input.fill("Hold until resumed");
  await input.press("Enter");
  await title("Edit follow-up").click();
  await page.getByLabel("Edit follow-up").fill("Revised after the run");
  await title("Save follow-up").click();
  await txt("Revised after the run").waitFor();
  await input.fill("Earlier follow-up");
  await input.press("Enter");
  await title("Move up").click();
  assert.equal(await page.locator(".chat-queue .clip").first().innerText(), "Earlier follow-up");
  await title("Remove follow-up").first().click();
  await title("Stop agent").click();
  await txt("Stopped").waitFor();
  await txt("Resume").waitFor();
  assert.equal(calls.length, 4);
  await page.waitForTimeout(300);
  await page.reload();
  await txt("Resume").waitFor();
  assert.equal(calls.length, 4);
  await title("Remove follow-up").click();
  await title("Select agent and model").click();
  await title("Claude Code").click();
  await capture("models");
  await txt("Opus 5.5").click();
  await title("Permissions").click();
  await page.getByRole("button", { name: /Workspace write/ }).click();
  await input.fill("Review the update");
  await send.click();
  await txt("Cancel").click();
  assert.equal(calls.length, 4);
  await send.click();
  await txt("Allow once").click();
  await txt("Names and tags").click();
  await txt("Submit answers").click();
  await txt("Approval required · Edit").waitFor();
  await page.reload();
  await txt("Approval required · Edit").waitFor();
  assert.equal(calls.length, 5, "Reload must not run a second provider");
  await capture("approval");
  await txt("Allow once").click();
  await txt("1 file changed").waitFor();
  await title("Stop agent").waitFor({ state: "detached" });
  await capture("changes");
  assert.equal(calls[4].access, "workspace-write");
  assert.equal(calls[4].sessionId, undefined);
  assert.equal(calls[4].provider, "claude");
  await title("Fork from here").first().click();
  await txt("Go to parent thread").waitFor();
  assert.equal(await chat.locator(".chat-user").count(), 1);
  await page.keyboard.press("Control+n");
  await input.fill(echo);
  await input.press("Enter");
  const reply = chat.locator(".chat-agent").filter({ hasText: textOnly });
  await reply.waitFor();
  assert.equal(await reply.locator(".chat-work").count(), 0, "No completed row while streaming");
  function savedReply(state: State): ChatMessage | undefined {
    return state.threads.find((t) => t.id === state.current)?.messages.find((m) => m.text === textOnly);
  }
  const persisted = page.waitForResponse(
    (response) =>
      response.url().endsWith("/api/persist") &&
      !!savedReply(response.request().postDataJSON()[0])?.finishedAt,
  );
  finish();
  const summary = reply.locator(".chat-work > summary");
  await summary.waitFor();
  const recorded = savedReply((await persisted).request().postDataJSON()[0]);
  assert(recorded?.createdAt && recorded.finishedAt);
  assert.deepEqual(recorded.providerStatuses, ["running", "done"]);
  assert(!recorded.steps?.length);
  const ms = recorded.finishedAt - recorded.createdAt;
  const label = "Worked for " + (ms < 1000 ? Math.max(ms, 1) + "ms" : (ms / 1000).toFixed(1) + "s");
  assert.equal(await summary.innerText(), label);
  await capture("text-only");
  await summary.click();
  await reply.getByText("Provider started").waitFor();
  await reply.getByText("Provider finished").waitFor();
  assert.equal(await reply.locator(".chat-step").count(), 0);
  await capture("text-only-expanded");
  await page.reload();
  await summary.waitFor();
  assert.equal(await summary.innerText(), label);
  await input.fill(noActivity);
  await input.press("Enter");
  const plain = chat.locator(".chat-agent").filter({ hasText: "Two fields." });
  await plain.locator(".chat-meta").waitFor();
  assert.equal(await plain.locator(".chat-work").count(), 0, "Timestamps alone are not activity");
  console.log("Recorded text-only lifecycle:", label);
  await page.setViewportSize({ width: 540, height: 650 });
  assert(await chat.evaluate((n) => n.scrollWidth === n.clientWidth));
  assert.deepEqual(errors, []);
  console.log(
    "Chat demo passed. Verified W Midnight styles, mentions, attachments, restore, plan, stream, queue, stop, model, approval, user input, changes and fork.",
  );
} finally {
  await browser.close();
  host.close();
  await rm(project.profile, { recursive: true, force: true });
}
