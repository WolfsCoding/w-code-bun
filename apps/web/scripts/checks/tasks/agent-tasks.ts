// Run after build:web. An agent makes, changes, runs and deletes scheduled tasks with W Code's own
// tools in the running workbench, and asks before one for another folder. The agent is scripted.
// Screenshots go to the folder given.
import assert from "node:assert/strict";
import { mkdir, rm } from "node:fs/promises";
import { join, resolve } from "node:path";
import { Database } from "bun:sqlite";
import { chromium } from "playwright";
import { createThread } from "../../../src/app/state";
import { startHost } from "@w-code/server";
import { scriptedAgent } from "@w-code/testing/agentFixture";
import { fixture } from "@w-code/testing/fixture";
import { tip } from "@w-code/testing/ui";
import { repoPath } from "@w-code/testing/repo";

const shots = resolve(process.argv[2] ?? "artifacts/agent-tasks");
await mkdir(shots, { recursive: true });
const project = await fixture();
const comet = join(project.profile, "comet");
await mkdir(comet);
{
  using db = new Database(project.database);
  const row = db.query<{ root: string; data: string }, []>("SELECT * FROM projects").get()!;
  const state = JSON.parse(row.data);
  for (const thread of state.threads) thread.access = "auto";
  db.run("UPDATE projects SET data=? WHERE root=?", [JSON.stringify(state), row.root]);
  const { project: _, ...launch } = createThread("codex", { project: "" });
  const threads = [{ ...launch, title: "Plan the launch" }];
  db.run("INSERT INTO projects VALUES (?,?)", [comet, JSON.stringify({ ...state, threads })]);
}
const agent = scriptedAgent();
const host = startHost({ ...project, assets: repoPath("dist"), run: agent.run });
const browser = await chromium.launch();
const errors: string[] = [];
const call = (tool: string, args: object) => `CALL ${tool} ${JSON.stringify(args)}`;
try {
  const page = await browser.newPage({ viewport: { width: 1450, height: 900 }, locale: "en-US" });
  page.setDefaultTimeout(8000);
  page.on("pageerror", (error) => errors.push(error.message));
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(host.url);
  const rows = (title: string) => page.locator(".threadbar [data-thread]").filter({ hasText: title });
  const chat = page.locator(".chat-log");
  const input = page.getByRole("textbox", { name: /message/i }).first();
  const card = page.getByRole("group", { name: "Approval required" });
  const settings = page.getByRole("dialog", { name: "Settings" });
  const button = (name: string) => settings.getByRole("button", { name, exact: true });
  const task = (name: string) => settings.locator(".pref-row").filter({ hasText: name });
  async function send(said: string, ...lines: string[]) {
    await input.fill([...lines, "SAY " + said].join("\n"));
    await tip(page, "Send message").click();
    await chat.getByText(said, { exact: true }).waitFor();
  }
  async function tasksPage() {
    await page.keyboard.press("Control+,");
    await button("Scheduled tasks").click();
  }
  async function closeSettings() {
    await button("Close").click();
    await settings.waitFor({ state: "detached" });
  }
  const last = () => JSON.parse(agent.answers.at(-1)!.text);

  await rows("Improve project search").locator(".tb-open").click();
  await send(
    "It runs every Friday.",
    call("schedule_task", {
      ...{ name: "Weekly notes", prompt: "SAY The notes are written." },
      ...{ when: "weekly", time: "16:30", days: ["friday"] },
    }),
  );
  const made = last();
  assert.equal(new Date(made.next).getDay(), 5);
  await tasksPage();
  await task("Weekly notes").getByText("4:30 PM", { exact: false }).first().waitFor();
  await page.screenshot({ path: join(shots, "made.png"), animations: "disabled" });
  await closeSettings();

  // A run starts a thread of its own, with the mode of the thread that made the task.
  await send("It runs.", call("run_scheduled_task", { task: made.task }));
  await rows("Weekly notes").getByLabel("Started by a schedule").waitFor();
  await rows("Weekly notes").locator('[data-status="Done"]').waitFor();
  assert.equal(agent.inputs.at(-1)!.access, "auto");

  // The project of another folder needs a yes. A wider mode is refused without a question.
  await send("No.", call("schedule_task", { task: made.task, access: "full-access" }));
  assert.match(agent.answers.at(-1)!.text, /cannot run in full-access/);
  await input.fill("CALL list_projects {}\nSAY Listed.");
  await tip(page, "Send message").click();
  await chat.getByText("Listed.", { exact: true }).waitFor();
  const other = last().projects.find((item: { name: string }) => item.name === "comet").id;
  await input.fill(
    call("schedule_task", {
      ...{ name: "Launch check", prompt: "SAY Ready." },
      when: "manual",
      project: other,
    }) + "\nSAY Asked first.",
  );
  await tip(page, "Send message").click();
  await card.getByText("Launch check").waitFor();
  await page.screenshot({ path: join(shots, "approval.png"), animations: "disabled" });
  await card.getByRole("button", { name: "Approve" }).click();
  await chat.getByText("Asked first.", { exact: true }).waitFor();
  assert.equal(last().project, other);

  await send(
    "Paused one.",
    call("schedule_task", { task: made.task, enabled: false }),
    call("list_scheduled_tasks", {}),
  );
  assert.deepEqual(
    last().tasks.map((item: { name: string; enabled: boolean }) => [item.name, item.enabled]),
    [
      ["Weekly notes", false],
      ["Launch check", true],
    ],
  );
  await send("Gone.", call("delete_scheduled_task", { task: made.task }));
  await tasksPage();
  await task("Launch check").waitFor();
  assert.equal(await task("Weekly notes").count(), 0);
  await rows("Weekly notes").waitFor({ state: "attached" });
  assert.deepEqual(errors, []);
  console.log("Agent task tools verified. Screenshots in " + shots);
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
