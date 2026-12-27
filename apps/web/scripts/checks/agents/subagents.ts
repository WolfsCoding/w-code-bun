// Run after build:web. Agents hand tasks to other agents in the running workbench: the threads show
// below their parent and in its Subagents list, ask there and can be stopped there. A Claude Code
// that starts an agent of its own is a stand-in that prints what Claude Code 2.1.355 does.
import { chromium } from "playwright";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import assert from "node:assert/strict";
import { fixture } from "@w-code/testing/fixture";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { lightMode, tip } from "@w-code/testing/ui";
import { startHost } from "@w-code/server";
import { runAgentWith } from "@w-code/agents";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/subagents");
await mkdir(shots, { recursive: true });
const project = await fixture();
const { profile, database } = project;
{
  using db = new Database(database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads)
    thread.access = thread.title === "Refine dark mode" ? "approval-required" : "full-access";
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
}

// The fake waits for this file before its agent goes on.
const go = join(profile, "go");
const claude = join(profile, "claude.ts");
await Bun.write(
  claude,
  `const out = (frame) => console.log(JSON.stringify(frame));
const say = (content, parent = null) =>
  out({ type: "assistant", parent_tool_use_id: parent, message: { content: [content] } });
const answer = (tool_use_id, content, parent = null) =>
  out({ type: "user", parent_tool_use_id: parent, message: { content: [{ type: "tool_result", tool_use_id, content }] } });
const task = { task_id: "t", tool_use_id: "agent", task_type: "local_agent", subagent_type: "Explore", prompt: "Look" };
out({ type: "system", subtype: "init", session_id: "native" });
say({ type: "tool_use", id: "agent", name: "Agent", input: {
  description: "Find every search call", prompt: "Look", subagent_type: "Explore", run_in_background: true } });
out({ type: "system", subtype: "task_started", ...task, is_backgrounded: true });
answer("agent", "Async agent launched successfully.");
say({ type: "text", text: "An agent is looking through the code." });
say({ type: "tool_use", id: "1", name: "Grep", input: { pattern: "search(" } }, "agent");
answer("1", "src/search.ts", "agent");
say({ type: "tool_use", id: "2", name: "Read", input: { file_path: "src/search.ts" } }, "agent");
while (!(await Bun.file(${JSON.stringify(go)}).exists())) await Bun.sleep(30);
answer("2", "text", "agent");
say({ type: "text", text: "Search is called in two places." }, "agent");
out({ type: "system", subtype: "task_notification", ...task, status: "completed", summary: "" });
say({ type: "text", text: "It is called in two places." });
out({ type: "result", subtype: "success", is_error: false });
process.exit(0);
`,
);

const agent = scriptedAgent();
let host = startHost({
  ...project,
  assets: repoPath("dist"),
  run: (input, emit) =>
    input.prompt.includes("Where is search called?")
      ? runAgentWith({ ...input, provider: "claude" }, emit, [process.execPath, claude])
      : agent.run(input, emit),
});
const browser = await chromium.launch();
const errors: string[] = [];
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, colorScheme: "dark" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const chat = page.locator(".chat-log");
  const strip = page.getByRole("region", { name: "Subagents" });
  const input = page.getByRole("textbox", { name: /message/i }).first();
  async function send(...lines: string[]) {
    await input.fill(lines.join("\n"));
    await tip(page, "Send message").click();
  }
  const capture = (name: string) =>
    page.screenshot({ path: join(shots, name + ".png"), animations: "disabled" });
  const call = (tool: string, args: object) => `CALL ${tool} ${JSON.stringify(args)}`;

  // Two tasks at once. Both show below their parent and in its list, and one is stopped there.
  await send(
    call("delegate_task", { title: "Check the tests", task: "HOLD tests\nSAY All 12 tests pass." }),
    call("delegate_task", { title: "Check the docs", task: "HOLD docs\nSAY Never said." }),
    call("wait_for_tasks", {}),
    "SAY Both are back.",
  );
  await strip.getByText("2 working").waitFor();
  const order = () =>
    page
      .locator(".threadbar [data-thread]")
      .evaluateAll((all) =>
        all.map(
          (row) =>
            (row.classList.contains("tb-nested") ? "> " : "") +
            row.querySelector(".tb-title")!.textContent,
        ),
      );
  const listed = await order();
  const parent = listed.indexOf("Improve project search");
  assert.deepEqual(listed.slice(parent, parent + 3), [
    "Improve project search",
    "> Check the tests",
    "> Check the docs",
  ]);
  await capture("delegates");
  await strip.getByRole("button", { name: "Stop Check the docs" }).click();
  await strip.getByText("1 working, 1 stopped").waitFor();
  agent.release("tests");
  await chat.getByText("Both are back.", { exact: true }).waitFor();
  await strip.getByText("1 done, 1 stopped").waitFor();
  const waited = JSON.parse(agent.answers.at(-1)!.text).tasks as Record<string, unknown>[];
  assert.deepEqual(
    waited.map((task) =>
      JSON.stringify(task)
        .match(/All 12 tests pass|stopped/i)?.[0]
        .toLowerCase(),
    ),
    ["all 12 tests pass", "stopped"],
  );

  // The list opens the thread, and the thread leads back.
  await strip.getByRole("button", { name: "Subagents" }).click();
  await strip.getByRole("button", { name: "Check the tests" }).click();
  await chat.getByText("All 12 tests pass.", { exact: true }).waitFor();
  await page.getByRole("button", { name: "Go to parent thread" }).click();
  await chat.getByText("Both are back.", { exact: true }).waitFor();

  // Settling the parent takes them along.
  await rows("Improve project search").hover();
  await rows("Improve project search").getByRole("button", { name: "Settle" }).click();
  await rows("Check the tests").waitFor({ state: "detached" });
  await page.getByRole("button", { name: /^Settled/ }).click();
  await rows("Check the tests").waitFor();
  assert.equal(await rows("Check the tests").getAttribute("data-section"), "Settled");

  // An approval a subagent needs shows in the parent's chat.
  await rows("Refine dark mode").locator(".tb-open").click();
  await send(
    call("delegate_task", {
      title: "Report the contrast bug",
      task: call("create_issue", { title: "Low contrast in dark mode", body: "See the sidebar." }),
    }),
    call("wait_for_tasks", {}),
    "SAY Reported.",
  );
  const card = page.getByRole("group", { name: "Approval required" });
  await card.getByRole("button", { name: "Approve" }).click();
  const theirs = page.getByRole("region", { name: "From Report the contrast bug" });
  await theirs.getByText("Low contrast in dark mode").waitFor();
  await strip.getByText("1 waiting for you").waitFor();
  await capture("approval");
  await theirs.getByRole("button", { name: "Decline" }).click();
  await chat.getByText("Reported.", { exact: true }).waitFor();
  assert.ok(agent.answers.some(({ text }) => text === "The user declined this."));

  // An agent Claude Code starts by itself: its work stays out of the conversation.
  await rows("Refine dark mode").locator(".tb-open").click();
  await send("Where is search called?");
  await strip.getByText("Find every search call").waitFor();
  await strip.getByText("1 working").waitFor();
  await strip.getByText("Find every search call").click();
  await strip.getByText("src/search.ts").waitFor();
  assert.equal(await strip.locator(".chat-subagent-steps li").count(), 2);
  await capture("native-working");

  // Its whole timeline opens beside the conversation while it works, and nobody can rewind it.
  await chat.evaluate((log) => (log.scrollTop = 40));
  await strip.getByRole("button", { name: "Open timeline" }).click();
  const view = page.getByRole("region", { name: "Subagent: Find every search call" });
  const theirsLog = view.getByRole("log");
  await theirsLog.getByText("Look", { exact: true }).waitFor();
  await theirsLog.getByText("Reading src/search.ts").first().waitFor();
  await theirsLog.getByRole("timer").waitFor();
  assert.equal(await view.getByRole("button", { name: /Rewind|Edit from|Fork|Review/ }).count(), 0);
  const pane = page.getByRole("complementary", { name: "Subagent timeline" });
  assert(await pane.isVisible());
  assert((await view.boundingBox())!.width <= (await pane.boundingBox())!.width);
  await capture("timeline-working");
  await Bun.write(go, "");
  await theirsLog.getByText("Search is called in two places.", { exact: true }).waitFor();
  await theirsLog.getByText(/^Worked/).click();
  await theirsLog.locator(".chat-tool-group > summary").click();
  await theirsLog.getByText("search(", { exact: false }).last().click();
  await capture("timeline-done");
  await view.getByRole("button", { name: "Back" }).click();
  await view.waitFor({ state: "detached" });
  await chat.getByText("It is called in two places.", { exact: true }).waitFor();
  await strip.getByText("Search is called in two places.").waitFor();
  assert.equal(await chat.getByText("Search is called in two places.").first().isVisible(), false);
  await capture("native-done");

  // All of it is still there after a restart.
  await page.waitForTimeout(400);
  await host.close();
  host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
  await page.goto(host.url);
  await rows("Refine dark mode").locator(".tb-open").first().click();
  await strip.getByRole("button", { name: "Subagents" }).click();
  await strip.getByText("Find every search call").click();
  await strip.getByText("Search is called in two places.").waitFor();
  await strip.getByText("Report the contrast bug").waitFor();

  // So is its timeline, which the next message closes.
  await lightMode(page);
  await rows("Refine dark mode").locator(".tb-open").first().click();
  await strip.getByRole("button", { name: "Subagents" }).click();
  await strip.getByText("Find every search call").click();
  await strip.getByRole("button", { name: "Open timeline" }).click({ button: "middle" });
  await theirsLog.getByText("Search is called in two places.", { exact: true }).waitFor();
  assert(!(await pane.isVisible()));
  await theirsLog.getByText(/^Worked/).click();
  await capture("timeline-light");
  await page.setViewportSize({ width: 480, height: 800 });
  assert.ok(await view.evaluate((el) => el.scrollWidth <= el.clientWidth));
  await capture("timeline-narrow");
  await send("SAY Thanks.");
  await view.waitFor({ state: "detached" });
  await chat.getByText("Thanks.", { exact: true }).waitFor();
  assert.deepEqual(errors, []);
  console.log("Subagents verified. Screenshots in " + shots);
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
  await rm(profile, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 }).catch(() => {});
}
